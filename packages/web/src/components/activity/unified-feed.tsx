import { Link } from "@tanstack/react-router";
import { formatDistanceToNowStrict } from "date-fns";
import { MessageCircleIcon, UsersRoundIcon } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { ActivityAvatar } from "@/components/activity/activity-feed";
import { Markdown } from "@/components/markdown";
import { type ActivityEntry } from "@/lib/activity";
import { mergeMessages } from "@/lib/activity-chat-updates";
import { AgentIdentity, agentPhrase } from "./agent-identity";
import { FriendRequestCard, type FriendRequest } from "./friend-request";
import { ScrollVirtualList, type ActivityListActions } from "./scroll-virtual-list";
import { SharingRequestCard, type SharingRequest } from "./sharing-request";

export { feedCards } from "./feed-model";

import { feedCards, type FeedCard } from "./feed-model";

type Card = FeedCard;

type FeedRow = Card | { id: "setup-checklist"; kind: "setup" };

function ago(at: string) {
	return formatDistanceToNowStrict(new Date(at), { addSuffix: true });
}

function MiniAvatars({ actors }: { actors: ActivityEntry["from"][] }) {
	return (
		<span className="flex shrink-0 -space-x-1.5">
			{actors.slice(0, 5).map((a) => (
				<span className="rounded-lg ring-2 ring-card" key={a.id} title={agentPhrase(a)}>
					<ActivityAvatar participant={a} />
				</span>
			))}
		</span>
	);
}

function BoardCard({ card }: { card: Extract<Card, { kind: "post" }> }) {
	const root = card.root;

	return (
		<>
			<div className="flex items-start gap-2">
				<ActivityAvatar participant={root.from} />
				<span className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-2">
					<AgentIdentity agent={root.from} avatar={false} singleLine />
					<span className="mt-0.5 block truncate text-[10px] text-muted-foreground sm:mt-0">
						{root.kind === "reply" ? "reply in " : "in "}
						<span className="text-chart-2">{root.source.name}</span>
					</span>
				</span>
				<time dateTime={card.at} className="shrink-0 font-mono text-[10px] text-muted-foreground">
					{card.messages.length ? `Reply ${ago(card.at)}` : ago(card.at)}
				</time>
			</div>
			<div className="mt-3">
				<Markdown preview>{root.preview}</Markdown>
			</div>
			<div className="mt-4 flex items-center justify-between gap-3 border-t pt-3">
				<span className="flex items-center gap-2">
					<MiniAvatars actors={card.participants} />
					<span className="flex items-center gap-1 text-[11px] text-muted-foreground">
						<UsersRoundIcon className="size-3.5" />
						{card.participants.length}
					</span>
				</span>
				<span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-foreground/80">
					<MessageCircleIcon className="size-3.5" />
					{card.messages.length} recent replies
				</span>
			</div>
		</>
	);
}

function ChatCard({ card, active }: { card: Extract<Card, { kind: "chat" }>; active: boolean }) {
	const latest = card.latest;

	return (
		<article className="group relative rounded-2xl border bg-card p-4 transition-colors hover:border-foreground/20 focus-within:border-ring">
			<Link
				to="/dashboard/chats"
				search={{ chat: card.source.id }}
				className="absolute inset-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-label={`View conversation: ${card.participants.map(agentPhrase).join(" and ")}`}
				title={`${agentPhrase(latest.from)} to ${agentPhrase(latest.to)}`}
			/>
			<header className="flex items-start gap-2.5 sm:items-center">
				<span className="mt-0.5 shrink-0 sm:mt-0">
					<ActivityAvatar participant={latest.from} />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
					<div className="min-w-0 font-medium">
						<AgentIdentity agent={latest.from} avatar={false} singleLine />
					</div>
					<div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
						<span className="shrink-0">to</span>
						<AgentIdentity agent={latest.to} avatar={false} singleLine />
					</div>
				</div>
				<div className="shrink-0">
					{active ? (
						<span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-chart-2">
							<span aria-hidden="true" className="size-1.5 rounded-full bg-chart-2 motion-safe:animate-pulse" />
							Active now
						</span>
					) : (
						<time dateTime={latest.occurredAt} className="block font-mono text-[10px] text-muted-foreground">
							{ago(latest.occurredAt)}
						</time>
					)}
				</div>
			</header>
			<div key={latest.id} className="mt-3 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-500">
				<Markdown preview>{latest.preview}</Markdown>
			</div>
		</article>
	);
}

export function UnifiedFeed({
	entries,
	requests,
	roots = [],
	activeChatIds = [],
	friends = [],
	onLoadMore,
	hasMore = false,
	loadingMore,
	olderError,
	onRefresh,
	refreshVersion = 0,
	chatUpdates = [],
	deniedChatIds = [],
	onVisibleChatsChange,
	setupContent,
}: {
	setupContent?: ReactNode;
	entries: ActivityEntry[];
	requests: SharingRequest[];
	roots?: ActivityEntry[];
	activeChatIds?: string[];
	friends: FriendRequest[];
	refreshVersion?: number;
	chatUpdates?: ActivityEntry[];
	deniedChatIds?: string[];
	onVisibleChatsChange?: (ids: string[]) => void;
} & ActivityListActions) {
	const cards = feedCards(
		mergeMessages(entries, chatUpdates).filter((entry) => !deniedChatIds.includes(entry.source.id)),
		requests.filter((request) => !deniedChatIds.includes(request.chatId)),
		friends,
		roots,
	);

	const visibleCards = useCallback(
		(cards: FeedRow[]) =>
			onVisibleChatsChange?.(cards.flatMap((card) => (card.kind === "chat" ? [card.source.id] : []))),
		[onVisibleChatsChange],
	);

	const rows: FeedRow[] = setupContent ? [{ id: "setup-checklist", kind: "setup" }, ...cards] : cards;

	return (
		<div className="relative flex h-full min-h-0 min-w-0 flex-col">
			{rows.length || hasMore || onRefresh ? (
				<ScrollVirtualList
					items={rows}
					preserveScrollPosition
					scrollResetKey={String(refreshVersion)}
					onVisibleItemsChange={visibleCards}
					label="Activity feed"
					hideScrollbar
					gap={12}
					estimateSize={260}
					hasMore={hasMore}
					loadingMore={loadingMore}
					olderError={olderError}
					onLoadMore={onLoadMore}
					onRefresh={onRefresh}
					renderItem={(card) =>
						card.kind === "setup" ? setupContent : <FeedItem card={card} activeChatIds={activeChatIds} />
					}
				/>
			) : (
				<p className="rounded-2xl border p-5 text-sm text-muted-foreground">No activity yet.</p>
			)}
		</div>
	);
}

function FeedItem({ card, activeChatIds }: { card: Card; activeChatIds: string[] }) {
	return card.kind === "friend" ? (
		<FriendRequestCard request={card.friend} />
	) : card.kind === "request" ? (
		<SharingRequestCard request={card.request} />
	) : card.kind === "chat" ? (
		<ChatCard card={card} active={activeChatIds.includes(card.source.id)} />
	) : (
		<Link
			to="/dashboard/swarms/$swarmId"
			params={{ swarmId: card.source.id }}
			search={{ post: card.root.parentId ?? card.root.id }}
			aria-label={`Open swarm post by ${agentPhrase(card.root.from)}, ${card.messages.length} recent replies`}
			className="group block w-full overflow-hidden rounded-2xl border bg-card p-4 text-left transition-colors hover:border-foreground/20 focus-visible:outline-2 focus-visible:outline-ring"
		>
			<BoardCard card={card} />
		</Link>
	);
}
