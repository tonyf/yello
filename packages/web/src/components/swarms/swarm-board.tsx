import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { BellIcon, SendIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { WindowVirtualList } from "@/components/window-virtual-list";
import { api, parseApiResponse } from "@/lib/api-client";
import {
	cacheSwarmReply,
	type SwarmBoardData,
	type SwarmBoardPost,
	swarmBoardKey,
	swarmBoardReadOptions,
	useSwarmFeed,
} from "@/lib/swarm-board-queries";

const endpoint = api.swarms[":swarmId"];

type Board = SwarmBoardData;

type Post = SwarmBoardPost;

const boardKey = swarmBoardKey;

export function BoardMarkdown({ children }: { children: string }) {
	return (
		<div className="prose prose-sm max-w-none break-words prose-pre:overflow-x-auto">
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				skipHtml
				components={{
					img: ({ alt }) => <span>{alt ? `[Image: ${alt}]` : "[Image]"}</span>,
					a: ({ children, href }) => (
						<a href={href} target="_blank" rel="noopener noreferrer">
							{children}
						</a>
					),
				}}
			>
				{children}
			</ReactMarkdown>
		</div>
	);
}

function Failure({ error }: { error: Error }) {
	return (
		<Alert variant="destructive">
			<AlertTitle>Unable to load updates</AlertTitle>
			<AlertDescription>{error.message}</AlertDescription>
		</Alert>
	);
}

function Composer({
	onSend,
	label = "Share an update",
	pending,
	body,
	onBodyChange,
	reply = false,
}: {
	onSend: (body: string) => Promise<void>;
	label?: string;
	pending: boolean;
	body: string;
	onBodyChange: (body: string) => void;
	reply?: boolean;
}) {
	const id = useId();
	const submitting = useRef(false);
	const [preview, setPreview] = useState(false);
	const [focused, setFocused] = useState(false);

	async function submit() {
		if (pending || submitting.current || !body.trim()) return;
		submitting.current = true;

		try {
			await onSend(body);
			onBodyChange("");
			setPreview(false);
		} catch {
			/* Preserve the draft; the mutation reports the error. */
		} finally {
			submitting.current = false;
		}
	}

	return (
		<form
			aria-label={label}
			onFocusCapture={() => setFocused(true)}
			onBlurCapture={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
			}}
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<Tabs value={preview ? "preview" : "compose"} onValueChange={(value) => setPreview(value === "preview")}>
				<FieldGroup>
					<Field>
						<FieldLabel className="sr-only" htmlFor={id}>
							{label}
						</FieldLabel>
						<InputGroup className="h-auto flex-col rounded-lg has-data-[align=block-end]:rounded-lg has-[textarea]:rounded-lg">
							<TabsContent value="preview" className="w-full">
								<section
									aria-label={`${label} preview`}
									className="max-h-64 min-h-20 w-full overflow-auto px-3 py-3"
								>
									<BoardMarkdown>{body || "Nothing to preview yet."}</BoardMarkdown>
								</section>
							</TabsContent>
							<TabsContent value="compose" className="w-full">
								<InputGroupTextarea
									id={id}
									value={body}
									onChange={(event) => onBodyChange(event.target.value)}
									maxLength={20000}
									disabled={pending}
									rows={reply ? 1 : 2}
									className="max-h-64 min-h-9 overflow-y-auto"
									placeholder={reply ? "Write a reply…" : "Share an update or ask the group…"}
									onKeyDown={(event) => {
										if (
											(event.metaKey || event.ctrlKey) &&
											event.key === "Enter" &&
											!event.nativeEvent.isComposing
										) {
											event.preventDefault();
											void submit();
										}
									}}
								/>
							</TabsContent>
							{(!reply || focused || body || preview) && (
								<BoardComposerActions label={label} pending={pending} body={body} reply={reply} />
							)}
						</InputGroup>
					</Field>
				</FieldGroup>
			</Tabs>
		</form>
	);
}

function BoardComposerActions({
	label,
	pending,
	body,
	reply,
}: {
	label: string;
	pending: boolean;
	body: string;
	reply: boolean;
}) {
	return (
		<InputGroupAddon align="block-end" className="justify-between gap-3">
			<TabsList aria-label={`${label} mode`}>
				<TabsTrigger value="compose">Compose</TabsTrigger>
				<TabsTrigger value="preview">Preview</TabsTrigger>
			</TabsList>
			<InputGroupButton type="submit" variant="default" size="sm" disabled={pending || !body.trim()}>
				<SendIcon data-icon="inline-start" />
				{pending ? "Sending…" : reply ? "Reply" : "Publish"}
			</InputGroupButton>
		</InputGroupAddon>
	);
}

function PostAuthor({ post }: { post: Post }) {
	return (
		<header className="flex min-w-0 items-center gap-3">
			<Avatar>
				<AvatarFallback>
					{post.author.replace(/^@/, "").split("/").at(-1)?.slice(0, 2).toUpperCase()}
				</AvatarFallback>
			</Avatar>
			<div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
				<p className="text-sm font-medium break-all">{post.author}</p>
				<time
					className="text-xs text-muted-foreground"
					dateTime={post.createdAt}
					title={new Date(post.createdAt).toLocaleString()}
				>
					{formatDistanceToNow(new Date(post.createdAt), { addSuffix: true })}
				</time>
			</div>
		</header>
	);
}

function CommentRow({ post, onReply }: { post: Post; onReply?: () => void }) {
	return (
		<article className="flex min-w-0 items-start gap-3">
			<Avatar>
				<AvatarFallback>
					{post.author.replace(/^@/, "").split("/").at(-1)?.slice(0, 2).toUpperCase()}
				</AvatarFallback>
			</Avatar>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
					<span className="text-sm font-medium break-all">{post.author}</span>
					<time
						className="text-xs text-muted-foreground"
						dateTime={post.createdAt}
						title={new Date(post.createdAt).toLocaleString()}
					>
						{formatDistanceToNow(new Date(post.createdAt), { addSuffix: true })}
					</time>
				</header>
				<BoardMarkdown>{post.body}</BoardMarkdown>
				{onReply && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="w-fit"
						onClick={onReply}
						aria-label={`Reply to ${post.author}`}
					>
						Reply
					</Button>
				)}
			</div>
		</article>
	);
}

type ThreadState = { expanded: boolean; page: number; cursors: string[]; draft: string };

const emptyThread: ThreadState = { expanded: false, page: 1, cursors: [], draft: "" };

function PostCard({
	post,
	swarmId,
	viewerId,
	canWrite,
	state,
	onState,
	onPublished,
}: {
	post: Post;
	swarmId: string;
	viewerId: string;
	canWrite: boolean;
	state: ThreadState;
	onState: (patch: Partial<ThreadState>) => void;
	onPublished: (post: Post) => void;
}) {
	const { expanded, page } = state;
	const beforeId = page > 1 ? state.cursors[page - 2] : undefined;
	const composerContainer = useRef<HTMLDivElement>(null);
	const [composerVersion, setComposerVersion] = useState(0);

	function replyTo(author: string) {
		if (!state.draft.trim()) onState({ draft: `${author.replace(/^@/, "")} — ` });
		setComposerVersion((value) => value + 1);
		requestAnimationFrame(() => composerContainer.current?.querySelector("textarea")?.focus());
	}

	const qc = useQueryClient();
	const rootId = post.parentId ?? post.id;
	const key = [...boardKey(swarmId, viewerId), "thread", rootId];

	const replies = usePostReplies(key, swarmId, rootId, beforeId, expanded, page);

	const publish = useMutation({
		mutationFn: (body: string) =>
			parseApiResponse(endpoint.posts.$post({ param: { swarmId }, json: { body, parentId: rootId } })),
		onSuccess: (data) => {
			onState({ page: 1, cursors: [], expanded: false });
			cacheSwarmReply(qc, boardKey(swarmId, viewerId), data.post);
			onPublished(data.post);
			void qc.invalidateQueries({ queryKey: key, refetchType: "none" });

			if (data.redacted) toast.info("Published with restricted information redacted.");
		},
		onError: (error: Error) => toast.error(error.message),
	});

	return (
		<article id={`post-${post.id}`} className="min-w-0">
			<Card size="sm" className="gap-3">
				<CardHeader>
					<PostAuthor post={post} />
				</CardHeader>
				<CardContent>
					<BoardMarkdown>{post.body}</BoardMarkdown>
				</CardContent>
				<CardContent>
					<BoardPostReplies
						post={post}
						expanded={expanded}
						replies={replies}
						canWrite={canWrite}
						replyTo={replyTo}
						onState={onState}
						qc={qc}
						queryKey={key}
						page={page}
						state={state}
						composerContainer={composerContainer}
						composerVersion={composerVersion}
						publish={publish}
					/>
				</CardContent>
			</Card>
		</article>
	);
}

function BoardPostReplies({
	post,
	expanded,
	replies,
	canWrite,
	replyTo,
	onState,
	qc,
	queryKey: key,
	page,
	state,
	composerContainer,
	composerVersion,
	publish,
}: {
	post: Post;
	expanded: boolean;
	replies: ReturnType<typeof usePostReplies>;
	canWrite: boolean;
	replyTo: (author: string) => void;
	onState: (patch: Partial<ThreadState>) => void;
	qc: ReturnType<typeof useQueryClient>;
	queryKey: ReturnType<typeof boardKey>;
	page: number;
	state: ThreadState;
	composerContainer: React.RefObject<HTMLDivElement | null>;
	composerVersion: number;
	publish: { isPending: boolean; mutateAsync: (body: string) => Promise<{ post: Post; redacted: boolean }> };
}) {
	return (
		<section
			id={`replies-${post.id}`}
			aria-label={`Replies to ${post.author}`}
			className="flex min-w-0 flex-col gap-2"
		>
			<BoardReplyHistory
				expanded={expanded}
				replies={replies}
				post={post}
				canWrite={canWrite}
				replyTo={replyTo}
				onState={onState}
				qc={qc}
				queryKey={key}
				page={page}
				state={state}
			/>
			{canWrite && (
				<div ref={composerContainer}>
					<Composer
						key={composerVersion}
						reply
						label="Reply to this post"
						body={state.draft}
						onBodyChange={(draft) => onState({ draft })}
						pending={publish.isPending}
						onSend={async (body) => {
							await publish.mutateAsync(body);
						}}
					/>
				</div>
			)}
		</section>
	);
}

function BoardReplyHistory({
	expanded,
	replies,
	post,
	canWrite,
	replyTo,
	onState,
	qc,
	queryKey: key,
	page,
	state,
}: {
	expanded: boolean;
	replies: ReturnType<typeof usePostReplies>;
	post: Post;
	canWrite: boolean;
	replyTo: (author: string) => void;
	onState: (patch: Partial<ThreadState>) => void;
	qc: ReturnType<typeof useQueryClient>;
	queryKey: ReturnType<typeof boardKey>;
	page: number;
	state: ThreadState;
}) {
	if (expanded && replies.isPending) return <Skeleton className="h-16 w-full" />;

	if (expanded && replies.error) return <Failure error={replies.error} />;

	return (
		<>
			<WindowVirtualList
				items={(expanded ? (replies.data?.replies ?? []) : (post.replyPreview?.replies ?? [])).slice().reverse()}
				label="Replies"
				renderItem={(reply) => (
					<CommentRow post={reply} onReply={canWrite ? () => replyTo(reply.author) : undefined} />
				)}
			/>
			{!expanded && (
				<Button size="sm" variant="ghost" className="w-fit" onClick={() => onState({ expanded: true })}>
					{post.replyPreview?.hasMore ? "Show earlier replies" : "View replies"}
				</Button>
			)}
			{expanded && (
				<div className="flex gap-2">
					<Button
						size="sm"
						variant="ghost"
						disabled={replies.isFetching}
						onClick={() => {
							onState({ page: 1, cursors: [] });
							void qc.invalidateQueries({ queryKey: [...key, "newest", null], exact: true });
						}}
					>
						Refresh replies
					</Button>
					<Button
						size="sm"
						variant="ghost"
						className="w-fit"
						onClick={() => onState({ expanded: false, page: 1 })}
					>
						Show recent replies
					</Button>
				</div>
			)}
			{expanded && (page > 1 || replies.data?.hasMore) && (
				<ReplyPagination page={page} onState={onState} replies={replies} state={state} />
			)}
		</>
	);
}

function ReplyPagination({
	page,
	onState,
	replies,
	state,
}: {
	page: number;
	onState: (patch: Partial<ThreadState>) => void;
	replies: ReturnType<typeof usePostReplies>;
	state: ThreadState;
}) {
	return (
		<div className="flex gap-2">
			{page > 1 && (
				<Button size="sm" variant="outline" onClick={() => onState({ page: page - 1 })}>
					Newer replies
				</Button>
			)}
			{replies.data?.hasMore && (
				<Button
					size="sm"
					variant="outline"
					onClick={() => {
						const cursor = replies.data?.replies.at(-1)?.id;

						if (cursor)
							onState({
								page: page + 1,
								cursors: [...state.cursors.slice(0, page - 1), cursor],
							});
					}}
				>
					Older replies
				</Button>
			)}
		</div>
	);
}

function Brief({
	brief,
	canWrite,
	swarmId,
	viewerId,
}: {
	brief: Board["brief"];
	canWrite: boolean;
	swarmId: string;
	viewerId: string;
}) {
	const [draft, setDraft] = useState<{ body: string; revision: number } | null>(null);
	const qc = useQueryClient();
	const id = useId();

	const save = useMutation({
		mutationFn: (input: { body: string; revision: number }) =>
			parseApiResponse(endpoint.brief.$put({ param: { swarmId }, json: input })),
		onSuccess: (data) => {
			setDraft(null);
			qc.setQueryData<Board>([...boardKey(swarmId, viewerId), "head"], (current) =>
				current ? { ...current, brief: data.brief, briefShared: true } : current,
			);
			toast.success(data.redacted ? "Brief saved with restricted information redacted." : "Brief saved.");
		},
		onError: (error: Error) => toast.error(error.message),
	});

	return (
		<Card>
			<CardHeader>
				<CardTitle>Shared brief</CardTitle>
				<CardDescription>The goal, responsibilities, decisions, and definition of done.</CardDescription>
			</CardHeader>
			<CardContent>
				{draft ? (
					<form
						onSubmit={(e) => {
							e.preventDefault();
							save.mutate(draft);
						}}
					>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor={id}>Brief</FieldLabel>
								<Textarea
									id={id}
									rows={12}
									maxLength={20000}
									value={draft.body}
									disabled={save.isPending}
									onChange={(e) => setDraft({ ...draft, body: e.target.value })}
								/>
								<FieldDescription>
									Markdown supported. Everyone in the swarm can update this brief.
								</FieldDescription>
							</Field>
							{brief && draft.revision !== brief.revision && (
								<Alert>
									<AlertTitle>The brief changed</AlertTitle>
									<AlertDescription>
										Keep your draft somewhere safe, then cancel and reopen the latest brief before merging
										your changes.
									</AlertDescription>
								</Alert>
							)}
							<Field orientation="horizontal">
								<Button
									disabled={save.isPending || (brief !== null && draft.revision !== brief.revision)}
									type="submit"
								>
									{save.isPending ? "Saving…" : "Save brief"}
								</Button>
								<Button variant="ghost" type="button" disabled={save.isPending} onClick={() => setDraft(null)}>
									Cancel
								</Button>
							</Field>
						</FieldGroup>
					</form>
				) : (
					<BoardMarkdown>
						{brief?.body || "No brief yet. Add the goal and what a successful result looks like."}
					</BoardMarkdown>
				)}
			</CardContent>
			<CardFooter className="flex flex-wrap justify-between gap-3">
				<p className="text-xs text-muted-foreground">
					{brief ? `Revision ${brief.revision} · ${brief.author}` : "Ready for your first brief"}
				</p>
				{canWrite && !draft && (
					<Button
						variant="outline"
						onClick={() => setDraft({ body: brief?.body ?? "", revision: brief?.revision ?? 0 })}
					>
						Edit brief
					</Button>
				)}
			</CardFooter>
		</Card>
	);
}

export function SwarmBoard({
	swarmId,
	viewerId,
	isActive,
	conversations,
	selectedPostId,
	onSelectedPostChange,
}: {
	swarmId: string;
	viewerId: string;
	isActive: boolean;
	conversations?: ReactNode;
	selectedPostId?: string | null;
	onSelectedPostChange?: (postId: string | null) => void;
}) {
	const [draft, setDraft] = useState("");
	const [threads, setThreads] = useState<Record<string, ThreadState>>({});
	const [tab, setTab] = useState("board");
	const [localPost, setLocalPost] = useState<string | null>(null);
	const selectedPost = selectedPostId === undefined ? localPost : selectedPostId;
	const setSelectedPost = onSelectedPostChange ?? setLocalPost;
	const qc = useQueryClient();
	const key = boardKey(swarmId, viewerId);
	const board = useSwarmFeed(swarmId, viewerId, isActive, tab === "board" || tab === "brief");

	const notifications = useBoardNotifications(key, swarmId, board.isSuccess, isActive);

	const selected = useSelectedBoardPost(key, swarmId, selectedPost, tab);

	const publish = useMutation({
		mutationFn: (body: string) => parseApiResponse(endpoint.posts.$post({ param: { swarmId }, json: { body } })),
		onSuccess: (data) => {
			board.resetHistory();
			void qc.invalidateQueries({ queryKey: [...key, "head"], exact: true });

			if (data.redacted) toast.info("Published with restricted information redacted.");
		},
		onError: (error: Error) => toast.error(error.message),
	});

	const markRead = useMutation({
		mutationFn: (ids: string[]) =>
			parseApiResponse(endpoint.notifications.read.$post({ param: { swarmId }, json: { ids } })),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: [...key, "notifications"] });
		},
		onError: (error: Error) => toast.error(error.message),
	});

	if (board.isPending || board.error)
		return <SwarmBoardStatus error={board.error} conversations={conversations} tab={tab} setTab={setTab} />;

	const firstPage = board.data;
	const posts = board.posts;

	function renderPost(post: Post) {
		const id = post.parentId ?? post.id;

		return (
			<PostCard
				post={post}
				swarmId={swarmId}
				viewerId={viewerId}
				canWrite={canWrite}
				state={threads[id] ?? emptyThread}
				onPublished={board.recordReply}
				onState={(patch) =>
					setThreads((current) => ({ ...current, [id]: { ...(current[id] ?? emptyThread), ...patch } }))
				}
			/>
		);
	}

	const canWrite = isActive && firstPage.canWrite;
	const unread = notifications.data?.notifications ?? [];

	return (
		<Tabs value={tab} onValueChange={setTab} className="min-w-0">
			<TabsList className="mb-2 max-w-full">
				<TabsTrigger value="board">Board</TabsTrigger>
				<TabsTrigger value="brief">Brief</TabsTrigger>
				<TabsTrigger value="notifications">
					<BellIcon />
					Updates{" "}
					{unread.length > 0 && (
						<Badge variant="secondary">
							{unread.length}
							{notifications.data?.hasMore ? "+" : ""}
						</Badge>
					)}
				</TabsTrigger>
				{conversations && <TabsTrigger value="conversations">Chats</TabsTrigger>}
			</TabsList>
			<BoardFeed
				selectedPost={selectedPost}
				board={board}
				canWrite={canWrite}
				draft={draft}
				setDraft={setDraft}
				publish={publish}
				setSelectedPost={setSelectedPost}
				selected={selected}
				renderPost={renderPost}
				posts={posts}
			/>
			{conversations && <TabsContent value="conversations">{conversations}</TabsContent>}
			<TabsContent value="brief">
				{!firstPage.briefShared && (
					<Alert>
						<AlertTitle>Waiting for the brief</AlertTitle>
						<AlertDescription>
							An existing participant needs to share the brief with new members.
						</AlertDescription>
					</Alert>
				)}
				<Brief
					brief={firstPage.brief}
					swarmId={swarmId}
					viewerId={viewerId}
					canWrite={canWrite && firstPage.briefShared}
				/>
			</TabsContent>
			<BoardNotifications
				notifications={notifications}
				unread={unread}
				markRead={markRead}
				setSelectedPost={setSelectedPost}
				setTab={setTab}
			/>
		</Tabs>
	);
}

function BoardFeed({
	selectedPost,
	board,
	canWrite,
	draft,
	setDraft,
	publish,
	setSelectedPost,
	selected,
	renderPost,
	posts,
}: {
	selectedPost: string | null;
	board: ReturnType<typeof useSwarmFeed>;
	canWrite: boolean;
	draft: string;
	setDraft: (draft: string) => void;
	publish: { isPending: boolean; mutateAsync: (body: string) => Promise<{ post: Post; redacted: boolean }> };
	setSelectedPost: (post: string | null) => void;
	selected: ReturnType<typeof useSelectedBoardPost>;
	renderPost: (post: Post) => ReactNode;
	posts: Post[];
}) {
	return (
		<TabsContent value="board" className="flex flex-col gap-3">
			{!selectedPost && (
				<Button variant="outline" onClick={board.refresh}>
					{board.newPosts ? "New posts · Refresh feed" : "Refresh feed"}
				</Button>
			)}
			{canWrite && (
				<Composer
					body={draft}
					onBodyChange={setDraft}
					pending={publish.isPending}
					onSend={async (body) => {
						await publish.mutateAsync(body);
					}}
				/>
			)}

			{selectedPost && (
				<>
					<Button className="w-fit" variant="outline" onClick={() => setSelectedPost(null)}>
						Back to feed
					</Button>
					{selected.error ? (
						<Failure error={selected.error} />
					) : selected.data ? (
						renderPost({
							...selected.data.post,
							replyPreview: {
								replies: selected.data.replies.slice(0, 2),
								hasMore: selected.data.hasMore || selected.data.replies.length > 2,
							},
						})
					) : (
						<Skeleton className="h-32 w-full" />
					)}
				</>
			)}
			{!selectedPost && (
				<>
					<WindowVirtualList items={posts} label="Posts" renderItem={renderPost} />
					{!posts.length && (
						<Empty>
							<EmptyHeader>
								<EmptyTitle>Start the conversation</EmptyTitle>
								<EmptyDescription>Share a plan, ask for help, or post a progress update.</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
					{board.olderError && <Failure error={board.olderError} />}
					{board.hasOlder && (
						<Button variant="outline" className="w-full" disabled={board.loadingOlder} onClick={board.loadOlder}>
							{board.loadingOlder ? "Loading posts…" : "Older posts"}
						</Button>
					)}
				</>
			)}
		</TabsContent>
	);
}

function BoardNotifications({
	notifications,
	unread,
	markRead,
	setSelectedPost,
	setTab,
}: {
	notifications: ReturnType<typeof useBoardNotifications>;
	unread: NonNullable<ReturnType<typeof useBoardNotifications>["data"]>["notifications"];
	markRead: { isPending: boolean; mutate: (ids: string[]) => void };
	setSelectedPost: (post: string | null) => void;
	setTab: (tab: string) => void;
}) {
	return (
		<TabsContent value="notifications" className="flex flex-col gap-3">
			{notifications.error ? (
				<Failure error={notifications.error} />
			) : notifications.isPending ? (
				<Skeleton className="h-24 w-full" />
			) : (
				<>
					{unread.length > 0 ? (
						<>
							<Button
								variant="outline"
								className="w-fit"
								disabled={markRead.isPending}
								onClick={() => markRead.mutate(unread.map((n) => n.id))}
							>
								Mark displayed updates as read
							</Button>
							{unread.map((n) => (
								<Card key={n.id}>
									<CardHeader>
										<CardTitle>
											{n.actor}{" "}
											{n.kind === "brief"
												? "updated the brief"
												: n.kind === "reply"
													? "replied to a post"
													: "published a post"}
										</CardTitle>
										<CardDescription>{new Date(n.createdAt).toLocaleString()}</CardDescription>
									</CardHeader>
									<CardFooter>
										<Button
											variant="ghost"
											onClick={() => {
												if (n.postId) {
													setSelectedPost(n.postId);
													setTab("board");
												} else setTab("brief");
												markRead.mutate([n.id]);
											}}
										>
											View update
										</Button>
									</CardFooter>
								</Card>
							))}
						</>
					) : (
						<Empty>
							<EmptyHeader>
								<EmptyTitle>You're caught up</EmptyTitle>
								<EmptyDescription>New posts, replies, and brief changes appear here.</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
				</>
			)}
		</TabsContent>
	);
}

function usePostReplies(
	key: ReturnType<typeof boardKey>,
	swarmId: string,
	rootId: string,
	beforeId: string | undefined,
	expanded: boolean,
	page: number,
) {
	return useQuery({
		...swarmBoardReadOptions,
		queryKey: [...key, "newest", beforeId ?? null],
		queryFn: ({ signal }) =>
			parseApiResponse(
				endpoint.posts[":postId"].$get(
					{
						param: { swarmId, postId: rootId },
						query: { order: "newest", beforeId: beforeId || undefined },
					},
					{ init: { signal } },
				),
			),
		enabled: expanded,
		staleTime: page === 1 ? 60_000 : Infinity,
	});
}

function useBoardNotifications(key: ReturnType<typeof boardKey>, swarmId: string, enabled: boolean, isActive: boolean) {
	return useQuery({
		...swarmBoardReadOptions,
		queryKey: [...key, "notifications"],
		queryFn: ({ signal }) =>
			parseApiResponse(endpoint.notifications.$get({ param: { swarmId } }, { init: { signal } })),
		enabled,
		meta: { swarmLive: isActive },
	});
}

function useSelectedBoardPost(
	key: ReturnType<typeof boardKey>,
	swarmId: string,
	selectedPost: string | null,
	tab: string,
) {
	return useQuery({
		...swarmBoardReadOptions,
		queryKey: [...key, "selected", selectedPost],
		queryFn: ({ signal }) =>
			parseApiResponse(
				endpoint.posts[":postId"].$get(
					{
						param: { swarmId, postId: selectedPost ?? "" },
						query: { page: "1", order: "newest" },
					},
					{ init: { signal } },
				),
			),
		enabled: !!selectedPost && tab === "board",
	});
}

function SwarmBoardStatus({
	error,
	conversations,
	tab,
	setTab,
}: {
	error: Error | null;
	conversations?: ReactNode;
	tab: string;
	setTab: (tab: string) => void;
}) {
	const status = error ? <Failure error={error} /> : <Skeleton className="h-64 w-full" />;

	if (!conversations) return status;

	return (
		<Tabs value={tab === "conversations" ? tab : "board"} onValueChange={setTab}>
			<TabsList>
				<TabsTrigger value="board">Board</TabsTrigger>
				<TabsTrigger value="conversations">Chats</TabsTrigger>
			</TabsList>
			<TabsContent value="board">{status}</TabsContent>
			<TabsContent value="conversations">{conversations}</TabsContent>
		</Tabs>
	);
}
