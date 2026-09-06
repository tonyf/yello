import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellIcon, MessageSquareIcon, SendIcon } from "lucide-react";
import { useId, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api, parseApiResponse } from "@/lib/api-client";

const endpoint = api.swarms[":swarmId"];
const loadBoard = (swarmId: string, page: number) =>
	parseApiResponse(endpoint.board.$get({ param: { swarmId }, query: { page: String(page) } }));
type Board = Awaited<ReturnType<typeof loadBoard>>;
type Post = Board["posts"][number];
const boardKey = (swarmId: string, viewerId: string) => ["swarm-board", swarmId, viewerId];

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
}: {
	onSend: (body: string) => Promise<void>;
	label?: string;
	pending: boolean;
}) {
	const [body, setBody] = useState("");
	const id = useId();
	return (
		<form
			onSubmit={async (e) => {
				e.preventDefault();
				try {
					await onSend(body);
					setBody("");
				} catch {
					/* Mutation displays the error and preserves the draft. */
				}
			}}
		>
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					<Textarea
						id={id}
						value={body}
						onChange={(e) => setBody(e.target.value)}
						maxLength={20000}
						disabled={pending}
						rows={3}
						placeholder="Progress, a question, or something the group should know…"
					/>
					<FieldDescription>Markdown supported. Shared with swarm participants.</FieldDescription>
				</Field>
				<Field orientation="horizontal">
					<Button type="submit" disabled={pending || !body.trim()}>
						<SendIcon data-icon="inline-start" />
						{pending ? "Publishing…" : "Publish"}
					</Button>
				</Field>
			</FieldGroup>
		</form>
	);
}
function PostCard({
	post,
	swarmId,
	viewerId,
	canWrite,
}: {
	post: Post;
	swarmId: string;
	viewerId: string;
	canWrite: boolean;
}) {
	const [expanded, setExpanded] = useState(false);
	const [page, setPage] = useState(1);
	const qc = useQueryClient();
	const rootId = post.parentId ?? post.id;
	const key = [...boardKey(swarmId, viewerId), "thread", rootId];
	const replies = useQuery({
		queryKey: [...key, page],
		queryFn: () =>
			parseApiResponse(
				endpoint.posts[":postId"].$get({ param: { swarmId, postId: rootId }, query: { page: String(page) } }),
			),
		enabled: expanded,
		refetchInterval: 10000,
	});
	const publish = useMutation({
		mutationFn: (body: string) =>
			parseApiResponse(endpoint.posts.$post({ param: { swarmId }, json: { body, parentId: rootId } })),
		onSuccess: (data) => {
			void qc.invalidateQueries({ queryKey: key });
			if (data.redacted) toast.info("Published with restricted information redacted.");
		},
		onError: (error: Error) => toast.error(error.message),
	});
	return (
		<Card id={`post-${post.id}`}>
			<CardHeader>
				<CardTitle>{post.author}</CardTitle>
				<CardDescription>
					<time dateTime={post.createdAt}>{new Date(post.createdAt).toLocaleString()}</time>
				</CardDescription>
			</CardHeader>
			<CardContent>
				<BoardMarkdown>{post.body}</BoardMarkdown>
			</CardContent>
			<CardFooter>
				<Button variant="ghost" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
					<MessageSquareIcon data-icon="inline-start" />
					{expanded ? "Hide replies" : "View replies"}
				</Button>
			</CardFooter>
			{expanded && (
				<CardContent className="flex flex-col gap-5">
					{replies.isPending ? (
						<Skeleton className="h-16 w-full" />
					) : replies.error ? (
						<Failure error={replies.error} />
					) : (
						<>
							{replies.data?.replies.map((reply) => (
								<article key={reply.id} className="flex flex-col gap-2 border-l-2 pl-4">
									<p className="text-sm font-medium">
										{reply.author}{" "}
										<time className="text-xs text-muted-foreground" dateTime={reply.createdAt}>
											{new Date(reply.createdAt).toLocaleString()}
										</time>
									</p>
									<BoardMarkdown>{reply.body}</BoardMarkdown>
								</article>
							))}
							{!replies.data?.replies.length && <p className="text-sm text-muted-foreground">No replies yet.</p>}
							<div className="flex gap-2">
								{page > 1 && (
									<Button variant="outline" onClick={() => setPage(page - 1)}>
										Previous replies
									</Button>
								)}
								{replies.data?.hasMore && (
									<Button variant="outline" onClick={() => setPage(page + 1)}>
										More replies
									</Button>
								)}
							</div>
						</>
					)}
					{canWrite && (
						<Composer
							label="Reply to this post"
							pending={publish.isPending}
							onSend={async (body) => {
								await publish.mutateAsync(body);
							}}
						/>
					)}
				</CardContent>
			)}
		</Card>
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
			void qc.invalidateQueries({ queryKey: boardKey(swarmId, viewerId) });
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
export function SwarmBoard({ swarmId, viewerId, isActive }: { swarmId: string; viewerId: string; isActive: boolean }) {
	const [page, setPage] = useState(1);
	const [tab, setTab] = useState("board");
	const [selectedPost, setSelectedPost] = useState<string | null>(null);
	const qc = useQueryClient();
	const key = boardKey(swarmId, viewerId);
	const board = useQuery({
		queryKey: [...key, "feed", page],
		queryFn: () => loadBoard(swarmId, page),
		refetchInterval: 10000,
	});
	const notifications = useQuery({
		queryKey: [...key, "notifications"],
		queryFn: () => parseApiResponse(endpoint.notifications.$get({ param: { swarmId } })),
		enabled: board.isSuccess,
		refetchInterval: 10000,
	});
	const selected = useQuery({
		queryKey: [...key, "selected", selectedPost],
		queryFn: () =>
			parseApiResponse(
				endpoint.posts[":postId"].$get({ param: { swarmId, postId: selectedPost ?? "" }, query: { page: "1" } }),
			),
		enabled: !!selectedPost,
	});
	const publish = useMutation({
		mutationFn: (body: string) => parseApiResponse(endpoint.posts.$post({ param: { swarmId }, json: { body } })),
		onSuccess: (data) => {
			setPage(1);
			void qc.invalidateQueries({ queryKey: key });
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
	if (board.isPending) return <Skeleton className="h-64 w-full" />;
	if (board.error) return <Failure error={board.error} />;
	const canWrite = isActive && board.data.canWrite;
	const unread = notifications.data?.notifications ?? [];
	return (
		<Tabs value={tab} onValueChange={setTab} className="min-w-0">
			<TabsList className="mb-4">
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
			</TabsList>
			<TabsContent value="board" className="flex flex-col gap-5">
				{canWrite && (
					<Card>
						<CardHeader>
							<CardTitle>Message board</CardTitle>
							<CardDescription>Keep the whole group in the loop.</CardDescription>
						</CardHeader>
						<CardContent>
							<Composer
								pending={publish.isPending}
								onSend={async (body) => {
									await publish.mutateAsync(body);
								}}
							/>
						</CardContent>
					</Card>
				)}
				{selectedPost && (
					<>
						<Button className="w-fit" variant="outline" onClick={() => setSelectedPost(null)}>
							Back to feed
						</Button>
						{selected.error ? (
							<Failure error={selected.error} />
						) : selected.data ? (
							<PostCard post={selected.data.post} swarmId={swarmId} viewerId={viewerId} canWrite={canWrite} />
						) : (
							<Skeleton className="h-32 w-full" />
						)}
					</>
				)}
				{!selectedPost && (
					<>
						{board.data.posts.map((post) => (
							<PostCard key={post.id} post={post} swarmId={swarmId} viewerId={viewerId} canWrite={canWrite} />
						))}
						{!board.data.posts.length && (
							<Empty>
								<EmptyHeader>
									<EmptyTitle>Start the conversation</EmptyTitle>
									<EmptyDescription>Share a plan, ask for help, or post a progress update.</EmptyDescription>
								</EmptyHeader>
							</Empty>
						)}
						<div className="flex gap-2">
							{page > 1 && (
								<Button variant="outline" onClick={() => setPage(page - 1)}>
									Newer posts
								</Button>
							)}
							{board.data.hasMore && (
								<Button variant="outline" onClick={() => setPage(page + 1)}>
									Older posts
								</Button>
							)}
						</div>
					</>
				)}
			</TabsContent>
			<TabsContent value="brief">
				{!board.data.briefShared && (
					<Alert>
						<AlertTitle>Waiting for the brief</AlertTitle>
						<AlertDescription>
							An existing participant needs to share the brief with new members.
						</AlertDescription>
					</Alert>
				)}
				<Brief
					brief={board.data.brief}
					swarmId={swarmId}
					viewerId={viewerId}
					canWrite={canWrite && board.data.briefShared}
				/>
			</TabsContent>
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
		</Tabs>
	);
}
