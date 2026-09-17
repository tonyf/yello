import type { ActivityEntry } from "@/lib/activity";
import type { FriendRequest } from "./friend-request";
import type { SharingRequest } from "./sharing-request";

type ConversationCard = {
	id: string;
	at: string;
	source: ActivityEntry["source"];
	messages: ActivityEntry[];
	participants: ActivityEntry["from"][];
};

export type FeedCard =
	| (ConversationCard & { kind: "chat"; latest: ActivityEntry })
	| (ConversationCard & { kind: "post"; root: ActivityEntry })
	| { id: string; at: string; kind: "request"; request: SharingRequest }
	| { id: string; at: string; kind: "friend"; friend: FriendRequest };

function participants(entries: ActivityEntry[]) {
	return [
		...new Map(
			entries
				.flatMap((entry) => [entry.from, entry.to])
				.flatMap((actor) => (actor.kind !== "swarm" ? [[actor.id ?? actor.name, actor] as const] : [])),
		).values(),
	];
}

function groupedMessages(entries: ActivityEntry[]) {
	const groups = new Map<string, ActivityEntry[]>();

	for (const entry of entries) {
		const key =
			entry.source.kind === "chat"
				? `chat-${entry.source.id}`
				: `post-${entry.source.id}-${entry.parentId ?? entry.id}`;

		const group = groups.get(key);

		if (group) group.push(entry);
		else groups.set(key, [entry]);
	}

	return groups;
}

function conversationCard(id: string, group: ActivityEntry[], roots: ActivityEntry[]): FeedCard {
	const messages = group.slice().sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
	const latest = messages[messages.length - 1];

	if (latest.source.kind === "chat")
		return {
			id,
			at: latest.occurredAt,
			kind: "chat",
			source: latest.source,
			messages,
			latest,
			participants: participants(messages),
		};
	const parentId = latest.parentId ?? latest.id;

	const root =
		messages.find((entry) => entry.id === parentId) ??
		roots.find((entry) => entry.id === parentId && entry.source.id === latest.source.id) ??
		latest;

	return {
		id,
		at: latest.occurredAt,
		kind: "post",
		root,
		source: latest.source,
		messages: messages.filter((entry) => entry.id !== parentId),
		participants: participants([root, ...messages]),
	};
}

export function feedCards(
	entries: ActivityEntry[],
	requests: SharingRequest[],
	friends: FriendRequest[] = [],
	roots: ActivityEntry[] = [],
): FeedCard[] {
	const cards = [...groupedMessages(entries)].map(([id, messages]) => conversationCard(id, messages, roots));

	for (const request of requests)
		cards.push({ id: `request-${request.id}`, kind: "request", request, at: request.decidedAt ?? request.createdAt });

	for (const friend of friends)
		cards.push({
			id: `friend-${friend.id}`,
			kind: "friend",
			friend,
			at: friend.occurredAt ?? friend.acceptedAt ?? friend.createdAt,
		});

	return cards.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

export type FeedPosition = Pick<FeedCard, "id" | "at">;

/** Merge older pages using frozen published timestamps. New arrivals and updated cards wait for publication. */
export function extendFeedOrder(published: FeedPosition[], latest: FeedPosition[]) {
	const current = new Set(latest.map((card) => card.id));
	const retained = published.filter((card) => current.has(card.id));
	const known = new Set(published.map((card) => card.id));
	const newest = published[0]?.at;
	const older = latest.filter((card) => !known.has(card.id) && (!newest || card.at <= newest));

	if (!older.length && retained.length === published.length) return published;

	return [...retained, ...older].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}
