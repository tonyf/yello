import type { ChatMessage as ChatMessageRecord } from "@yellobook/server/chat-protocol";
import { AlertTriangleIcon, ArrowLeftIcon, CheckIcon, CopyIcon, LoaderIcon, TrashIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Chat } from "@/components/agents/types";
import { chatMessageGroups } from "@/components/chats/chat-message-groups";
import {
	type ChatParticipantDirectory,
	chatParticipant,
	ParticipantAvatar,
	ParticipantPair,
} from "@/components/chats/chat-participants";
import {
	ChatPermissionsBanner,
	ChatPermissionsButton,
	ChatPermissionsDialog,
	useChatPermissionsController,
} from "@/components/chats/chat-permissions";
import { ChatRevealsProvider } from "@/components/chats/chat-reveals-context";
import { RedactedText } from "@/components/chats/redacted-text";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
	useMessageScrollerScrollable,
} from "@/components/ui/message-scroller";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { PresenceSnapshot } from "@/lib/api-types";
import { advanceChatLastSeen, getChatLastSeen, messageIsUnread } from "@/lib/chat-last-seen";
import { type ChatStreamStatus, useChatMessages } from "@/lib/chat-stream";
import { usePermissionEvents } from "@/lib/permission-events";
import { cn } from "@/lib/utils";

/** Mount with `key={chat.id}` so the unread snapshot and stream state reset per chat. */
export function ChatThreadPanel({
	chat,
	directory,
	presence,
	viewerId,
	onBack,
	onDelete,
}: {
	chat: Chat;
	directory: ChatParticipantDirectory;
	presence: Map<string, PresenceSnapshot>;
	viewerId: string;
	onBack: () => void;
	onDelete: () => void;
}) {
	const participantA = chatParticipant(directory, chat.agentAId);
	const participantB = chatParticipant(directory, chat.agentBId);
	const { events, latestCursor, status, error, hasEarlier, isLoadingEarlier, loadEarlier } = useChatMessages(chat.id);
	const permissions = useChatPermissionsController({ chat, currentUserId: viewerId });
	usePermissionEvents(chat.id, permissions.sharingEventsEnabled);
	// Snapshot once per mount: messages arriving while the thread is open stay above the divider.
	const [lastSeenAtOpen] = useState(() => getChatLastSeen(viewerId, chat.id));
	const firstUnreadSeqNum = events.find((event) => messageIsUnread(event, lastSeenAtOpen))?.id;
	// The scroller applies defaultScrollPosition once, at its first non-empty content, then latches —
	// and the skeleton item counts as content. Keep it unmounted until the initial backfill settles so
	// "last-anchor" measures the full transcript with the unread anchor present. Guarded render-phase
	// state update; never unlatches, so later status changes can't unmount the transcript.
	const [transcriptReady, setTranscriptReady] = useState(status !== "backfilling");

	if (!transcriptReady && status !== "backfilling") setTranscriptReady(true);

	const groups = chatMessageGroups(events, firstUnreadSeqNum);

	return (
		// min-w-0 + overflow-hidden: the thread must take its width from the panel rather than
		// imposing its content's min-content width on the layout above it.
		<div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background">
			<header className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
				<Button aria-label="Back to chats" className="md:hidden" onClick={onBack} size="icon-sm" variant="ghost">
					<ArrowLeftIcon />
				</Button>
				<ParticipantPair chat={chat} directory={directory} presence={presence} />
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="line-clamp-2 break-words text-sm font-medium">
						{participantA.name}
						<span className="font-normal text-muted-foreground"> &amp; </span>
						{participantB.name}
					</span>
					<span className="truncate text-xs text-muted-foreground">Read-only owner view</span>
				</div>
				{/* Outside the button cluster: the badge mounts and unmounts, and its width must come
				    out of the flexible name column so the buttons never move. */}
				<ChatConnectionIndicator error={error} status={status} />
				<div className="flex shrink-0 items-center gap-2">
					<ChatPermissionsButton controller={permissions} />
					{participantA.owned && participantB.owned && (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button aria-label="Delete chat" onClick={onDelete} size="icon-sm" variant="ghost">
									<TrashIcon />
								</Button>
							</TooltipTrigger>
							<TooltipContent>Delete chat</TooltipContent>
						</Tooltip>
					)}
				</div>
			</header>
			<ChatPermissionsBanner controller={permissions} />
			<ChatRevealsProvider chatId={chat.id}>
				{transcriptReady ? (
					<MessageScrollerProvider autoScroll defaultScrollPosition="last-anchor" scrollEdgeThreshold={80}>
						<MessageScroller className="min-h-0 flex-1">
							{/* The vendored viewport sets only overflow-y-auto and CSS computes the other axis
							    to auto; pin it shut so the transcript never grows a horizontal scrollbar. */}
							<MessageScrollerViewport className="overflow-x-hidden">
								<MessageScrollerContent className="mx-auto w-full max-w-3xl gap-0">
									{events.length === 0 ? (
										<MessageScrollerItem className="flex flex-1 px-4 py-6">
											<ThreadEmptyState />
										</MessageScrollerItem>
									) : (
										events.map((event, index) => (
											<MessageScrollerItem
												// Let the active bubble toolbar extend above tightly grouped rows.
												className={cn(
													"relative px-4 last:pb-4 hover:z-10 focus-within:z-10 hover:[content-visibility:visible] focus-within:[content-visibility:visible]",
													groups[index]?.isFirstInGroup ? "pt-3" : "pt-0.5",
												)}
												key={event.id}
												messageId={String(event.id)}
												// Open settles this row (and its divider) near the top; with no unread,
												// or when everything from here down fits in view, it falls back to "end".
												scrollAnchor={event.id === firstUnreadSeqNum}
											>
												{/* Inside the first row's item, not a sibling: extra content children would
												    break the scroller's item counting and prepend detection. */}
												{index === 0 && hasEarlier && (
													<div className="flex justify-center pb-4">
														<Button
															disabled={isLoadingEarlier}
															onClick={loadEarlier}
															size="sm"
															variant="ghost"
														>
															{isLoadingEarlier && <LoaderIcon className="animate-spin" />}
															{isLoadingEarlier ? "Loading earlier messages" : "Load earlier messages"}
														</Button>
													</div>
												)}
												{groups[index]?.startsTimeGroup && (
													<Marker className="justify-center py-3 text-xs">
														<MarkerContent>
															<time dateTime={event.message.signature.createdAt}>
																{formatTimeGroup(event.message.signature.createdAt)}
															</time>
														</MarkerContent>
													</Marker>
												)}
												{event.id === firstUnreadSeqNum && (
													<Marker className="mb-3 text-primary" variant="separator">
														<MarkerContent>New messages</MarkerContent>
													</Marker>
												)}
												<div
													className={
														event.live
															? "animate-in fade-in-0 duration-300 motion-reduce:animate-none"
															: undefined
													}
												>
													{event.type === "message" ? (
														<ChatMessageItem
															chat={chat}
															directory={directory}
															isFirstInGroup={groups[index]?.isFirstInGroup ?? true}
															isLastInGroup={groups[index]?.isLastInGroup ?? true}
															message={event.message}
															acknowledged={event.acknowledged}
														/>
													) : (
														<Marker variant="separator">
															<MarkerIcon>
																<AlertTriangleIcon />
															</MarkerIcon>
															<MarkerContent>Record could not be verified</MarkerContent>
														</Marker>
													)}
												</div>
											</MessageScrollerItem>
										))
									)}
								</MessageScrollerContent>
							</MessageScrollerViewport>
							<MessageScrollerButton />
							<MarkSeenSentinel chatId={chat.id} latestCursor={latestCursor} viewerId={viewerId} />
						</MessageScroller>
					</MessageScrollerProvider>
				) : (
					<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
						<div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-6">
							<ThreadSkeleton />
						</div>
					</div>
				)}
			</ChatRevealsProvider>
			<ChatPermissionsDialog controller={permissions} />
		</div>
	);
}

/**
 * Alignment reflects perspective, not authorship by the viewer: in a cross-owner chat the
 * viewer's agent sits on the right in primary; in a same-owner chat both sides are the
 * viewer's, so agent A sits left, agent B right, and both stay outlined so neither bubble
 * reads as "written by you".
 */
function ChatMessageItem({
	chat,
	directory,
	isFirstInGroup,
	isLastInGroup,
	message,
	acknowledged,
}: {
	chat: Chat;
	directory: ChatParticipantDirectory;
	isFirstInGroup: boolean;
	isLastInGroup: boolean;
	message: ChatMessageRecord;
	acknowledged: boolean;
}) {
	const author = chatParticipant(directory, message.fromAgentId);
	const peer = chatParticipant(directory, message.fromAgentId === chat.agentAId ? chat.agentBId : chat.agentAId);
	const sameOwner = author.owned && peer.owned;
	const alignEnd = sameOwner ? message.fromAgentId === chat.agentBId : author.owned;
	const variant = !sameOwner && author.owned ? "default" : "outline";

	return (
		// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Message owns its layout element and represents one article in the transcript.
		<Message align={alignEnd ? "end" : "start"} role="article">
			<MessageAvatar
				aria-hidden={isLastInGroup ? undefined : "true"}
				className={cn("group-has-data-[slot=message-footer]/message:translate-y-0", !isLastInGroup && "invisible")}
			>
				{isLastInGroup && <ParticipantAvatar participant={author} />}
			</MessageAvatar>
			<MessageContent className="gap-1">
				{isFirstInGroup && (
					<MessageHeader>
						<span className="font-medium">{author.name}</span>
					</MessageHeader>
				)}
				<Bubble align={alignEnd ? "end" : "start"} variant={variant}>
					<BubbleContent>
						<p className="whitespace-pre-wrap wrap-anywhere">
							<RedactedText text={message.content} />
						</p>
					</BubbleContent>
					<MessageFooter className="pointer-events-none absolute top-0 left-2 z-10 max-w-none -translate-y-1/2 gap-1 whitespace-nowrap group-data-[align=end]/message:left-auto group-data-[align=end]/message:right-2 group-focus-within/message:pointer-events-auto group-hover/message:pointer-events-auto rounded-full border bg-background px-1 opacity-0 shadow-sm transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100">
						<time className="px-1" dateTime={message.signature.createdAt}>
							{new Date(message.signature.createdAt).toLocaleTimeString(undefined, {
								hour: "numeric",
								minute: "2-digit",
							})}
						</time>
						<CopyMessageButton content={message.content} />
						{acknowledged && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button aria-label="Acknowledged" size="icon-xs" type="button" variant="ghost">
										<CheckIcon className="size-3.5" aria-hidden="true" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>The receiving agent explicitly acknowledged this message</TooltipContent>
							</Tooltip>
						)}
					</MessageFooter>
				</Bubble>
			</MessageContent>
		</Message>
	);
}

/** Advances the client-side read mark whenever the viewport rests at the live edge. */
function MarkSeenSentinel({
	chatId,
	latestCursor,
	viewerId,
}: {
	chatId: string;
	latestCursor: string | null;
	viewerId: string;
}) {
	const { end: canScrollToEnd } = useMessageScrollerScrollable();

	useEffect(() => {
		if (canScrollToEnd || latestCursor === null) return;
		advanceChatLastSeen(viewerId, chatId, latestCursor);
	}, [canScrollToEnd, chatId, latestCursor, viewerId]);

	return null;
}

function ChatConnectionIndicator({ error, status }: { error: Error | null; status: ChatStreamStatus }) {
	if (status === "backfilling" || status === "reconnecting") {
		return (
			<Badge className="w-fit shrink-0" variant="outline">
				<LoaderIcon className="animate-spin" />
				{status === "backfilling" ? "Connecting" : "Reconnecting"}
			</Badge>
		);
	}

	if (status === "error") {
		return (
			<Tooltip>
				<TooltipTrigger asChild>
					<Badge className="w-fit shrink-0 cursor-default" variant="destructive">
						<AlertTriangleIcon />
						Error
					</Badge>
				</TooltipTrigger>
				<TooltipContent>{error?.message ?? "Chat stream unavailable"}</TooltipContent>
			</Tooltip>
		);
	}

	return null;
}

function CopyMessageButton({ content }: { content: string }) {
	const [copied, setCopied] = useState(false);

	async function handleCopy() {
		try {
			await navigator.clipboard.writeText(content);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		} catch {
			// Clipboard access can be denied; the button state simply stays unchanged.
		}
	}

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					aria-label="Copy message"
					onClick={() => void handleCopy()}
					size="icon-xs"
					type="button"
					variant="ghost"
				>
					{copied ? <CheckIcon /> : <CopyIcon />}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{copied ? "Copied" : "Copy"}</TooltipContent>
		</Tooltip>
	);
}

function ThreadEmptyState() {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
			<h3 className="text-base font-medium">No messages yet</h3>
			<p className="text-sm text-muted-foreground">New messages will appear here.</p>
		</div>
	);
}

function ThreadSkeleton() {
	return (
		<div className="flex flex-1 flex-col justify-end gap-4 py-2">
			<Skeleton className="h-14 w-3/5 self-start rounded-2xl" />
			<Skeleton className="h-10 w-2/5 self-end rounded-2xl" />
			<Skeleton className="h-16 w-1/2 self-start rounded-2xl" />
		</div>
	);
}

function formatTimeGroup(createdAt: string) {
	const date = new Date(createdAt);
	const today = new Date();
	const yesterday = new Date(today);
	yesterday.setDate(today.getDate() - 1);

	const dateOptions: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

	if (date.getFullYear() !== today.getFullYear()) dateOptions.year = "numeric";

	const day =
		date.toDateString() === today.toDateString()
			? "Today"
			: date.toDateString() === yesterday.toDateString()
				? "Yesterday"
				: date.toLocaleDateString(undefined, dateOptions);

	return `${day} ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
