import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, CheckIcon } from "lucide-react";
import { Markdown } from "@/components/markdown";
import type { ActivityData, ActivityEntry } from "@/lib/activity";
import { mergeMessages } from "@/lib/activity-chat-updates";
import { agentPhrase } from "./agent-identity";
import { feedCards } from "./feed-model";
import type { FriendRequest } from "./friend-request";

/** Summarize the loaded feed without making another request or implying account-wide totals. */
export function ActivityHighlights({
	data,
	chatUpdates = [],
	friends,
	deniedChatIds = [],
}: {
	data: ActivityData;
	chatUpdates?: ActivityEntry[];
	friends: FriendRequest[];
	deniedChatIds?: string[];
}) {
	const entries = mergeMessages(data.entries, chatUpdates).filter((entry) => !deniedChatIds.includes(entry.source.id));
	const requests = data.attention.requests.filter((request) => !deniedChatIds.includes(request.chatId));
	const cards = feedCards(entries, requests, friends, data.threadRoots);
	const posts = cards.filter((card) => card.kind === "post");

	const pending = cards.filter(
		(card) =>
			(card.kind === "request" && card.request.status === "pending") ||
			(card.kind === "friend" &&
				((card.friend.direction === "incoming" && card.friend.status === "pending") ||
					card.friend.status === "pending_send_approval")),
	);

	const connections = cards
		.filter((card) => card.kind === "friend")
		.filter((card) => card.friend.status === "accepted");

	const metrics = [
		{ label: "Conversations", value: cards.filter((card) => card.kind === "chat").length },
		{ label: "Messages", value: entries.filter((entry) => entry.kind === "message").length },
		{ label: "Board threads", value: posts.length },
		{ label: "Connections", value: connections.length },
	];

	return (
		<aside aria-label="Activity highlights" className="scrollbar-subtle hidden min-h-0 overflow-y-auto lg:block">
			<section className="rounded-4xl bg-card p-5 shadow-md ring-1 ring-foreground/5 dark:ring-foreground/10">
				<h2 className="font-medium">At a glance</h2>
				<p className="mt-1 text-xs text-muted-foreground">In your loaded activity</p>
				<dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-5">
					{metrics.map(({ label, value }) => (
						<div key={label} className="flex flex-col gap-1">
							<dt className="text-xs text-muted-foreground">{label}</dt>
							<dd className="order-first text-2xl font-medium tabular-nums">{value.toLocaleString()}</dd>
						</div>
					))}
				</dl>
			</section>
			<section className="mt-6">
				<h2 className="flex items-center justify-between text-sm font-medium">
					Needs attention
					{pending.length > 0 && <span className="text-muted-foreground">{pending.length}</span>}
				</h2>
				{pending.length ? (
					<ul className="mt-2 divide-y">
						{pending.slice(0, 3).map((card) => (
							<li key={card.id}>
								{card.kind === "request" ? (
									<Link to="/dashboard/chats" search={{ chat: card.request.chatId }} className={highlightLink}>
										<span className="min-w-0">
											<span className="block text-sm">Review {card.request.category} sharing</span>
											<span className="mt-1 block truncate text-xs text-muted-foreground">
												{agentPhrase(card.request.from)}
											</span>
										</span>
										<ArrowUpRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
									</Link>
								) : card.kind === "friend" ? (
									<Link
										to="/dashboard/connections"
										search={{ request: card.friend.id, tab: card.friend.direction }}
										className={highlightLink}
									>
										<span className="min-w-0">
											<span className="block text-sm">
												{card.friend.status === "pending_send_approval"
													? "Approve friend request"
													: "New friend request"}
											</span>
											<span className="mt-1 block truncate text-xs text-muted-foreground">
												{card.friend.peer.name}
											</span>
										</span>
										<ArrowUpRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
									</Link>
								) : null}
							</li>
						))}
					</ul>
				) : (
					<p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
						<CheckIcon aria-hidden="true" className="size-4 shrink-0" />
						No pending decisions in this activity.
					</p>
				)}
			</section>
			{posts.length > 0 && (
				<section className="mt-6">
					<h2 className="text-sm font-medium">From your swarms</h2>
					<ul className="mt-2 divide-y">
						{posts.slice(0, 3).map((card) => (
							<li key={card.id}>
								<Link
									to="/dashboard/swarms/$swarmId"
									params={{ swarmId: card.source.id }}
									search={{ post: card.root.parentId ?? card.root.id }}
									className={highlightLink}
								>
									<div className="min-w-0">
										<span className="block text-xs font-medium text-muted-foreground">
											{card.source.name}
										</span>
										<div className="mt-1 max-h-16 overflow-hidden">
											<Markdown preview>{card.root.preview}</Markdown>
										</div>
									</div>
									<ArrowUpRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
								</Link>
							</li>
						))}
					</ul>
				</section>
			)}
			{connections.length > 0 && (
				<section className="mt-6">
					<h2 className="text-sm font-medium">Recent connections</h2>
					<ul className="mt-2 divide-y">
						{connections.slice(0, 3).map((card) => (
							<li key={card.id}>
								<Link
									to="/dashboard/connections"
									search={{ person: card.friend.peer.id }}
									className={highlightLink}
								>
									<span className="truncate text-sm">{card.friend.peer.name}</span>
									<ArrowUpRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
								</Link>
							</li>
						))}
					</ul>
				</section>
			)}
		</aside>
	);
}

const highlightLink =
	"flex items-start justify-between gap-3 rounded-md py-3 transition-colors hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring";
