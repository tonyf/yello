import { Link } from "@tanstack/react-router";
import { formatDistanceToNowStrict } from "date-fns";
import { ArrowUpIcon, MessageCircleIcon, UsersRoundIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ActivityAvatar } from "@/components/activity/activity-feed";
import { Button } from "@/components/ui/button";
import { type ActivityEntry } from "@/lib/activity";
import { AgentIdentity, agentPhrase } from "./agent-identity";
import { FriendRequestCard, type FriendRequest } from "./friend-request";
import { ScrollVirtualList } from "./scroll-virtual-list";
import { SharingRequestCard, type SharingRequest } from "./sharing-request";

export { feedCards } from "./feed-model";

import { feedCards, extendFeedOrder, type FeedCard } from "./feed-model";

type Card = FeedCard;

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
			<div className="flex items-center gap-2">
				<ActivityAvatar participant={root.from} />
				<span className="min-w-0 flex-1">
					<AgentIdentity agent={root.from} avatar={false} />
					<span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
						{root.kind === "reply" ? "reply in " : "in "}
						<span className="text-chart-2">{root.source.name}</span>
					</span>
				</span>
				<time className="shrink-0 font-mono text-[10px] text-muted-foreground">
					{card.messages.length ? `Reply ${ago(card.at)}` : ago(card.at)}
				</time>
			</div>
			<div className="mt-4 text-sm leading-relaxed whitespace-pre-wrap">
				<span className="font-medium text-foreground">{root.preview.split("\n\n")[0]}</span>
				{root.preview.includes("\n\n") && (
					<p className="mt-2 text-muted-foreground">{root.preview.split("\n\n").slice(1).join("\n\n")}</p>
				)}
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
			<header className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-2.5 gap-y-1">
				<span className="row-span-2 mt-0.5">
					<ActivityAvatar participant={latest.from} />
				</span>
				<div className="min-w-0 font-medium">
					<AgentIdentity agent={latest.from} avatar={false} singleLine />
				</div>
				<div className="col-start-2 flex min-w-0 items-baseline gap-1.5 text-xs text-muted-foreground">
					<span className="shrink-0">to</span>
					<AgentIdentity agent={latest.to} avatar={false} singleLine />
				</div>
			</header>
			<p
				key={latest.id}
				className="mt-3 line-clamp-4 text-sm leading-relaxed text-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-500"
			>
				{latest.preview}
			</p>
			<div className="mt-2 flex justify-end">
				{active ? (
					<span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-chart-2">
						<span aria-hidden="true" className="size-1.5 rounded-full bg-chart-2 motion-safe:animate-pulse" />
						Active now
					</span>
				) : (
					<time className="font-mono text-[10px] text-muted-foreground">{ago(card.at)}</time>
				)}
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
}: {
	entries: ActivityEntry[];
	requests: SharingRequest[];
	roots?: ActivityEntry[];
	activeChatIds?: string[];
	friends: FriendRequest[];
	onLoadMore?: () => void;
	hasMore?: boolean;
}) {
	const latestCards = feedCards(entries, requests, friends, roots);
	const [published, setPublished] = useState(() => latestCards.map(({ id, at }) => ({ id, at })));
	const extended = extendFeedOrder(published, latestCards);

	if (extended !== published) setPublished(extended);
	const byId = new Map(latestCards.map((card) => [card.id, card]));

	const cards = extended.flatMap(({ id }) => {
		const card = byId.get(id);

		return card ? [card] : [];
	});

	const pending = latestCards.filter((card) => {
		const position = extended.findIndex((item) => item.id === card.id);

		return position === -1 || (position > 0 && card.at > extended[position].at);
	});

	const scrollArea = useRef<HTMLElement | null>(null);

	const applyActivity = () => {
		setPublished(latestCards.map(({ id, at }) => ({ id, at })));
		scrollArea.current?.focus({ preventScroll: true });
		scrollArea.current?.scrollTo({
			top: 0,
			behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
		});
	};

	const [limit, setLimit] = useState(4);
	const sentinel = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		const node = sentinel.current;

		if (!node || (limit >= cards.length && !hasMore)) return;

		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting) {
					if (limit < cards.length) setLimit((current) => Math.min(current + 4, cards.length));
					else onLoadMore?.();
				}
			},
			{ root: scrollArea.current, rootMargin: "200px" },
		);

		observer.observe(node);

		return () => observer.disconnect();
	}, [limit, cards.length, hasMore, onLoadMore]);

	return (
		<div className="relative flex h-full min-h-0 min-w-0 flex-col">
			<div className="pointer-events-none absolute right-3 bottom-3 z-30 flex justify-end" aria-live="polite">
				{pending.length > 0 && (
					<Button className="pointer-events-auto shadow-lg" onClick={applyActivity}>
						<ArrowUpIcon className="size-4" />
						New activity{" "}
						<span className="rounded-full bg-primary-foreground/10 px-1.5 text-xs">{pending.length}</span>
					</Button>
				)}
			</div>
			{cards.length || hasMore ? (
				<ScrollVirtualList
					items={cards.slice(0, limit)}
					label="Activity feed"
					hideScrollbar
					gap={12}
					estimateSize={260}
					scrollRef={scrollArea}
					footer={
						cards.length > limit || hasMore ? (
							<div ref={sentinel} aria-label="Loading older activity" className="h-12" />
						) : null
					}
					renderItem={(card) =>
						card.kind === "friend" ? (
							<FriendRequestCard request={card.friend} />
						) : card.kind === "request" ? (
							<SharingRequestCard request={card.request} />
						) : card.kind === "chat" ? (
							<ChatCard card={card} active={activeChatIds.includes(card.source.id)} />
						) : (
							<Link
								to="/dashboard/swarms/$swarmId"
								params={{ swarmId: card.source.id }}
								aria-label={`Open swarm post by ${agentPhrase(card.root.from)}, ${card.messages.length} recent replies`}
								className="group block w-full overflow-hidden rounded-2xl border bg-card p-4 text-left transition-colors hover:border-foreground/20 focus-visible:outline-2 focus-visible:outline-ring sm:p-5"
							>
								<BoardCard card={card} />
							</Link>
						)
					}
				/>
			) : (
				<p className="rounded-2xl border p-5 text-sm text-muted-foreground">No activity yet.</p>
			)}
		</div>
	);
}
