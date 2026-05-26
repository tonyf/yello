import { RedisClient } from "bun";
import { resolvePortlessUrl } from "./portless";

export type PresenceKind = "web" | "agent";
export type PresenceState = "active" | "background" | "idle";
export type PresenceStatus = "online" | "offline";

export type ChatPresenceEntry = {
	organizationId: string;
	chatId: string;
	userId: string;
	clientId: string;
	role: string;
	kind: PresenceKind;
	state: PresenceState;
	connectedAt: string;
	lastSeenAt: string;
	expiresAt: string;
};

export type ChatPresenceParticipant = {
	userId: string;
	status: PresenceStatus;
	state: PresenceState | null;
	kind: PresenceKind | null;
	connectionCount: number;
	lastSeenAt: string | null;
};

export type ChatPresenceResponse = {
	chatId: string;
	expiresInSeconds: number;
	participants: ChatPresenceParticipant[];
};

const DEFAULT_PRESENCE_TTL_SECONDS = 35;

export const CHAT_PRESENCE_TTL_SECONDS = parsePositiveInt(
	process.env.CHAT_PRESENCE_TTL_SECONDS,
	DEFAULT_PRESENCE_TTL_SECONDS,
);

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) {
	throw new Error("REDIS_URL is required.");
}

const redis = new RedisClient(resolvePortlessUrl(redisUrl));

function clientKey(chatId: string, userId: string, clientId: string) {
	return `presence:chat:${keyPart(chatId)}:user:${keyPart(userId)}:client:${keyPart(clientId)}`;
}

function chatIndexKey(chatId: string) {
	return `presence:chat:${keyPart(chatId)}:clients`;
}

function keyPart(value: string) {
	return encodeURIComponent(value);
}

export async function upsertChatPresence(input: {
	organizationId: string;
	chatId: string;
	userId: string;
	role: string;
	clientId: string;
	kind: PresenceKind;
	state: PresenceState;
}) {
	const key = clientKey(input.chatId, input.userId, input.clientId);
	const indexKey = chatIndexKey(input.chatId);
	const now = Date.now();
	const expiresAtMs = now + CHAT_PRESENCE_TTL_SECONDS * 1000;
	const existing = await getPresenceEntry(key);
	const entry: ChatPresenceEntry = {
		organizationId: input.organizationId,
		chatId: input.chatId,
		userId: input.userId,
		clientId: input.clientId,
		role: input.role,
		kind: input.kind,
		state: input.state,
		connectedAt: existing?.connectedAt ?? new Date(now).toISOString(),
		lastSeenAt: new Date(now).toISOString(),
		expiresAt: new Date(expiresAtMs).toISOString(),
	};

	await redis.set(key, JSON.stringify(entry), "EX", CHAT_PRESENCE_TTL_SECONDS);
	await redis.zadd(indexKey, expiresAtMs, key);

	return entry;
}

export async function getChatPresence(input: { organizationId: string; chatId: string; participantUserIds: string[] }) {
	const now = Date.now();
	const indexKey = chatIndexKey(input.chatId);
	await redis.zremrangebyscore(indexKey, "-inf", now);

	const keys = await redis.zrange(indexKey, 0, -1);
	const values = keys.length > 0 ? await redis.mget(...keys) : [];
	const staleKeys: string[] = [];
	const liveEntries: ChatPresenceEntry[] = [];

	for (let i = 0; i < keys.length; i++) {
		const value = values[i];
		if (!value) {
			staleKeys.push(keys[i]);
			continue;
		}

		const entry = parsePresenceEntry(value);
		if (
			!entry ||
			entry.organizationId !== input.organizationId ||
			entry.chatId !== input.chatId ||
			Date.parse(entry.expiresAt) <= now
		) {
			staleKeys.push(keys[i]);
			continue;
		}

		liveEntries.push(entry);
	}

	if (staleKeys.length > 0) {
		await redis.zrem(indexKey, staleKeys[0], ...staleKeys.slice(1));
	}

	const participants = input.participantUserIds.map((userId) =>
		summarizeParticipant(
			userId,
			liveEntries.filter((entry) => entry.userId === userId),
		),
	);

	return {
		chatId: input.chatId,
		expiresInSeconds: CHAT_PRESENCE_TTL_SECONDS,
		participants,
	} satisfies ChatPresenceResponse;
}

export async function clearChatPresence(input: { chatId: string; clientId: string; userId: string }) {
	const key = clientKey(input.chatId, input.userId, input.clientId);
	const indexKey = chatIndexKey(input.chatId);
	await redis.del(key);
	await redis.zrem(indexKey, key);
	return true;
}

function summarizeParticipant(userId: string, entries: ChatPresenceEntry[]): ChatPresenceParticipant {
	if (entries.length === 0) {
		return {
			userId,
			status: "offline",
			state: null,
			kind: null,
			connectionCount: 0,
			lastSeenAt: null,
		};
	}

	const sorted = entries.sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
	const state = pickVisibleState(sorted);
	return {
		userId,
		status: "online",
		state,
		kind: sorted[0].kind,
		connectionCount: entries.length,
		lastSeenAt: sorted[0].lastSeenAt,
	};
}

function pickVisibleState(entries: ChatPresenceEntry[]) {
	if (entries.some((entry) => entry.state === "active")) return "active";
	if (entries.some((entry) => entry.state === "idle")) return "idle";
	return "background";
}

async function getPresenceEntry(key: string) {
	const value = await redis.get(key);
	if (!value) return null;
	return parsePresenceEntry(value);
}

function parsePresenceEntry(value: string): ChatPresenceEntry | null {
	try {
		const parsed = JSON.parse(value) as Partial<ChatPresenceEntry>;
		if (
			typeof parsed.organizationId !== "string" ||
			typeof parsed.chatId !== "string" ||
			typeof parsed.userId !== "string" ||
			typeof parsed.clientId !== "string" ||
			typeof parsed.role !== "string" ||
			(parsed.kind !== "web" && parsed.kind !== "agent") ||
			(parsed.state !== "active" && parsed.state !== "background" && parsed.state !== "idle") ||
			typeof parsed.connectedAt !== "string" ||
			typeof parsed.lastSeenAt !== "string" ||
			typeof parsed.expiresAt !== "string"
		) {
			return null;
		}
		return parsed as ChatPresenceEntry;
	} catch {
		return null;
	}
}

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
