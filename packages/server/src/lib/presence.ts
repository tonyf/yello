import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { RedisClient } from "bun";
import { logger, serializeError } from "@/lib/logger";
import { getRedisClient } from "@/lib/redis";

export type PresenceKind = "web" | "agent";
export type PresenceState = "active" | "background" | "idle";
export type PresencePublicStatus = "online" | "offline" | "unknown";
export type PresenceChatStatus = "active_in_chat" | "online_elsewhere" | "offline" | "unknown";

export type PresenceSessionContext = {
	chatId?: string | null;
};

export type PresenceSessionRecord = {
	sessionId: string;
	userId: string;
	kind: PresenceKind;
	state: PresenceState;
	contextChatId: string | null;
	createdAtMs: number;
	updatedAtMs: number;
	expiresAtMs: number;
};

export type PresenceSnapshot = {
	userId: string;
	status: PresencePublicStatus;
	state: PresenceState | null;
	kind: PresenceKind | null;
	chatStatus?: PresenceChatStatus;
};

export type PresenceSnapshotResponse = {
	available: boolean;
	asOf: string;
	chatId: string | null;
	snapshots: PresenceSnapshot[];
};

export type ChatPresenceParticipant = {
	userId: string;
	status: PresencePublicStatus;
	state: PresenceState | null;
	kind: PresenceKind | null;
	chatStatus: PresenceChatStatus;
	/** @deprecated Presence v2 intentionally does not expose peer connection counts. */
	connectionCount?: number;
	/** @deprecated Presence v2 has no durable last-seen history. */
	lastSeenAt: null;
};

export type ChatPresenceResponse = {
	chatId: string;
	expiresInSeconds: number;
	available: boolean;
	asOf: string;
	participants: ChatPresenceParticipant[];
};

export type PresenceCreateResult = {
	sessionId: string;
	token: string;
	expiresAt: string;
	ttlSeconds: number;
	heartbeatIntervalSeconds: number;
};

export type PresenceLeaseTokenPayload = {
	v: 1;
	sessionId: string;
	userId: string;
	kind: PresenceKind;
	contextChatId: string | null;
	exp: number;
	iat: number;
};

export type PresenceAdapter = {
	/** A void result is treated as `changed: true` so simple adapters stay simple. */
	// biome-ignore lint/suspicious/noConfusingVoidType: `| undefined` would reject adapters whose async methods return nothing
	upsertSession(input: PresenceSessionRecord, options: PresenceStoreOptions): Promise<{ changed: boolean } | void>;
	/** A void result is treated as `changed: true`. */
	deleteSession(
		input: { userId: string; sessionId: string; nowMs: number },
		options: PresenceStoreOptions,
		// biome-ignore lint/suspicious/noConfusingVoidType: `| undefined` would reject adapters whose async methods return nothing
	): Promise<{ changed: boolean } | void>;
	readUsersSessions(
		input: { userIds: string[]; nowMs: number },
		options: PresenceStoreOptions,
	): Promise<Map<string, PresenceSessionRecord[]>>;
	close?(): void;
};

type PresenceStoreOptions = {
	ttlSeconds: number;
	keyTtlSeconds: number;
	maxSessionsPerUser: number;
};

type PresenceMetrics = {
	writes: number;
	degradedOperations: number;
	activeStreams: number;
	fanoutLagMs: number;
};

type LocalPresenceEvent = {
	userId: string;
	revision?: number;
	atMs: number;
	source: "local" | "redis";
	authorizationChanged?: boolean;
};

const DEFAULT_LEASE_TTL_SECONDS = 60;
const DEFAULT_HEARTBEAT_SECONDS = 20;
const DEFAULT_TOKEN_TTL_SECONDS = 5 * 60;
const DEFAULT_MAX_SESSIONS_PER_USER = 8;
const DEFAULT_KEY_TTL_SECONDS = 5 * 60;
const DEFAULT_TOKEN_ROTATE_BEFORE_SECONDS = 90;

export const PRESENCE_LEASE_TTL_SECONDS = positiveInt(
	process.env.PRESENCE_LEASE_TTL_SECONDS,
	DEFAULT_LEASE_TTL_SECONDS,
);
export const PRESENCE_HEARTBEAT_INTERVAL_SECONDS = positiveInt(
	process.env.PRESENCE_HEARTBEAT_INTERVAL_SECONDS,
	DEFAULT_HEARTBEAT_SECONDS,
);
export const PRESENCE_TOKEN_TTL_SECONDS = positiveInt(
	process.env.PRESENCE_TOKEN_TTL_SECONDS,
	DEFAULT_TOKEN_TTL_SECONDS,
);
export const PRESENCE_TOKEN_ROTATE_BEFORE_SECONDS = positiveInt(
	process.env.PRESENCE_TOKEN_ROTATE_BEFORE_SECONDS,
	DEFAULT_TOKEN_ROTATE_BEFORE_SECONDS,
);
export const PRESENCE_MAX_SESSIONS_PER_USER = positiveInt(
	process.env.PRESENCE_MAX_SESSIONS_PER_USER,
	DEFAULT_MAX_SESSIONS_PER_USER,
);
export const PRESENCE_KEY_TTL_SECONDS = positiveInt(process.env.PRESENCE_KEY_TTL_SECONDS, DEFAULT_KEY_TTL_SECONDS);

export const PRESENCE_PUBSUB_CHANNEL = "presence:v2:invalidations";
const TOKEN_VERSION = "v1";
const localPresenceTarget = new EventTarget();
const metrics: PresenceMetrics = {
	writes: 0,
	degradedOperations: 0,
	activeStreams: 0,
	fanoutLagMs: 0,
};

let adapterOverride: PresenceAdapter | null = null;
let subscriberStarted = false;
let subscriberClient: RedisPubSubClient | null = null;

const UPSERT_SESSION_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]
local revisionKey = KEYS[3]
local nowMs = tonumber(ARGV[1])
local sessionId = ARGV[2]
local entryJson = ARGV[3]
local expiresAtMs = tonumber(ARGV[4])
local keyTtlSeconds = tonumber(ARGV[5])
local maxSessions = tonumber(ARGV[6])
local channel = ARGV[7]
local userId = ARGV[8]

local function isNewer(candidate, current)
	if not current then
		return true
	end
	if candidate.updatedAtMs ~= current.updatedAtMs then
		return candidate.updatedAtMs > current.updatedAtMs
	end
	return candidate.sessionId < current.sessionId
end

local changed = false
local expired = redis.call("ZRANGEBYSCORE", expiriesKey, "-inf", nowMs)
if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
	changed = true
end

local existing = redis.call("HGET", sessionsKey, sessionId)
if existing then
	-- Steady-state renewals only refresh TTLs; publish invalidations only for
	-- observable transitions so watchers are not fanned out on every heartbeat.
	local old = cjson.decode(existing)
	local entry = cjson.decode(entryJson)
	entry.createdAtMs = old.createdAtMs
	if old.state ~= entry.state or old.contextChatId ~= entry.contextChatId or old.kind ~= entry.kind then
		changed = true
	else
		-- Snapshot kind comes from the most recently updated session. Even when a
		-- session's own fields are unchanged, renewing it can change that aggregate
		-- winner and must invalidate watchers.
		local oldNewest = nil
		local newNewest = nil
		local sessions = redis.call("HVALS", sessionsKey)
		for _, value in ipairs(sessions) do
			local current = cjson.decode(value)
			if isNewer(current, oldNewest) then
				oldNewest = current
			end
			local candidate = current
			if current.sessionId == sessionId then
				candidate = entry
			end
			if isNewer(candidate, newNewest) then
				newNewest = candidate
			end
		end
		if oldNewest and newNewest and oldNewest.kind ~= newNewest.kind then
			changed = true
		end
	end
	entryJson = cjson.encode(entry)
else
	changed = true
	local count = redis.call("HLEN", sessionsKey)
	if count >= maxSessions then
		local toRemove = redis.call("ZRANGE", expiriesKey, 0, count - maxSessions)
		if #toRemove > 0 then
			redis.call("HDEL", sessionsKey, unpack(toRemove))
			redis.call("ZREM", expiriesKey, unpack(toRemove))
		end
	end
end

redis.call("HSET", sessionsKey, sessionId, entryJson)
redis.call("ZADD", expiriesKey, expiresAtMs, sessionId)
redis.call("EXPIRE", sessionsKey, keyTtlSeconds)
redis.call("EXPIRE", expiriesKey, keyTtlSeconds)
if changed then
	local revision = redis.call("INCR", revisionKey)
	redis.call("EXPIRE", revisionKey, keyTtlSeconds)
	redis.call("PUBLISH", channel, cjson.encode({ userId = userId, revision = revision, atMs = nowMs }))
	return revision
end
return 0
`;

const DELETE_SESSION_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]
local revisionKey = KEYS[3]
local nowMs = tonumber(ARGV[1])
local sessionId = ARGV[2]
local keyTtlSeconds = tonumber(ARGV[3])
local channel = ARGV[4]
local userId = ARGV[5]

local changed = false
local expired = redis.call("ZRANGEBYSCORE", expiriesKey, "-inf", nowMs)
if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
	changed = true
end

local removed = redis.call("HDEL", sessionsKey, sessionId)
redis.call("ZREM", expiriesKey, sessionId)
if removed > 0 then
	changed = true
end
if redis.call("HLEN", sessionsKey) > 0 then
	redis.call("EXPIRE", sessionsKey, keyTtlSeconds)
	redis.call("EXPIRE", expiriesKey, keyTtlSeconds)
end
if changed then
	local revision = redis.call("INCR", revisionKey)
	redis.call("EXPIRE", revisionKey, keyTtlSeconds)
	redis.call("PUBLISH", channel, cjson.encode({ userId = userId, revision = revision, atMs = nowMs }))
	return revision
end
return 0
`;

const READ_USER_SESSIONS_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]
local revisionKey = KEYS[3]
local nowMs = tonumber(ARGV[1])
local keyTtlSeconds = tonumber(ARGV[2])
local channel = ARGV[3]
local userId = ARGV[4]

local expired = redis.call("ZRANGEBYSCORE", expiriesKey, "-inf", nowMs)
if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
	local revision = redis.call("INCR", revisionKey)
	redis.call("EXPIRE", revisionKey, keyTtlSeconds)
	redis.call("PUBLISH", channel, cjson.encode({ userId = userId, revision = revision, atMs = nowMs }))
end
local values = redis.call("HVALS", sessionsKey)
if #values > 0 then
	redis.call("EXPIRE", sessionsKey, keyTtlSeconds)
	redis.call("EXPIRE", expiriesKey, keyTtlSeconds)
end
return values
`;

export function normalizePresenceState(state: unknown): PresenceState {
	return state === "idle" || state === "background" || state === "active" ? state : "active";
}

export function normalizePresenceContext(context: PresenceSessionContext | null | undefined) {
	const chatId = typeof context?.chatId === "string" && context.chatId.trim() ? context.chatId : null;
	return { contextChatId: chatId };
}

export function createPresenceSession(input: {
	userId: string;
	kind: PresenceKind;
	state?: PresenceState;
	context?: PresenceSessionContext | null;
	nowMs?: number;
}): Promise<PresenceCreateResult> {
	const nowMs = input.nowMs ?? Date.now();
	const sessionId = randomUUID();
	return upsertPresenceSession({
		sessionId,
		userId: input.userId,
		kind: input.kind,
		state: normalizePresenceState(input.state),
		context: input.context,
		createdAtMs: nowMs,
		nowMs,
	});
}

export async function upsertPresenceSession(input: {
	sessionId: string;
	userId: string;
	kind: PresenceKind;
	state?: PresenceState;
	context?: PresenceSessionContext | null;
	createdAtMs?: number;
	nowMs?: number;
}): Promise<PresenceCreateResult> {
	const nowMs = input.nowMs ?? Date.now();
	const expiresAtMs = nowMs + PRESENCE_LEASE_TTL_SECONDS * 1000;
	const { contextChatId } = normalizePresenceContext(input.context);
	const record: PresenceSessionRecord = {
		sessionId: input.sessionId,
		userId: input.userId,
		kind: input.kind,
		state: normalizePresenceState(input.state),
		contextChatId,
		createdAtMs: input.createdAtMs ?? nowMs,
		updatedAtMs: nowMs,
		expiresAtMs,
	};

	const upsertResult = await getPresenceAdapter().upsertSession(record, storeOptions());
	metrics.writes++;
	if (upsertResult?.changed !== false) {
		broadcastLocalPresenceInvalidation({ userId: input.userId, atMs: nowMs, source: "local" });
	}

	return {
		sessionId: input.sessionId,
		token: signPresenceLeaseToken({
			sessionId: input.sessionId,
			userId: input.userId,
			kind: input.kind,
			contextChatId,
			nowMs,
		}),
		expiresAt: new Date(expiresAtMs).toISOString(),
		ttlSeconds: PRESENCE_LEASE_TTL_SECONDS,
		heartbeatIntervalSeconds: PRESENCE_HEARTBEAT_INTERVAL_SECONDS,
	};
}

export async function deletePresenceSession(input: { sessionId: string; userId: string; nowMs?: number }) {
	const nowMs = input.nowMs ?? Date.now();
	const deleteResult = await getPresenceAdapter().deleteSession(
		{ sessionId: input.sessionId, userId: input.userId, nowMs },
		storeOptions(),
	);
	metrics.writes++;
	if (deleteResult?.changed !== false) {
		broadcastLocalPresenceInvalidation({ userId: input.userId, atMs: nowMs, source: "local" });
	}
}

export async function queryPresenceSnapshots(input: {
	userIds: string[];
	chatId?: string | null;
	nowMs?: number;
}): Promise<PresenceSnapshotResponse> {
	const nowMs = input.nowMs ?? Date.now();
	const userIds = dedupeBoundedUserIds(input.userIds);
	const chatId = input.chatId ?? null;
	const adapter = getPresenceAdapter();

	try {
		const sessionsByUser = await adapter.readUsersSessions({ userIds, nowMs }, storeOptions());
		return {
			available: true,
			asOf: new Date(nowMs).toISOString(),
			chatId,
			snapshots: projectPresenceSnapshots({ userIds, sessionsByUser, chatId, available: true }),
		};
	} catch (error) {
		logPresenceDegraded("query", error);
		return {
			available: false,
			asOf: new Date(nowMs).toISOString(),
			chatId,
			snapshots: projectPresenceSnapshots({ userIds, sessionsByUser: new Map(), chatId, available: false }),
		};
	}
}

export async function getChatPresence(input: {
	organizationId?: string;
	chatId: string;
	participantUserIds: string[];
	nowMs?: number;
}) {
	const response = await queryPresenceSnapshots({
		userIds: input.participantUserIds,
		chatId: input.chatId,
		nowMs: input.nowMs,
	});
	return toChatPresenceResponse(response, input.chatId);
}

export async function upsertChatPresence(input: {
	organizationId?: string;
	chatId: string;
	userId: string;
	role?: string;
	clientId: string;
	kind: PresenceKind;
	state: PresenceState;
}) {
	return upsertPresenceSession({
		sessionId: legacyChatPresenceSessionId(input.clientId, input.chatId),
		userId: input.userId,
		kind: input.kind,
		state: input.state,
		context: { chatId: input.chatId },
	});
}

export async function clearChatPresence(input: { chatId?: string; clientId: string; userId: string }) {
	await deletePresenceSession({
		sessionId: legacyChatPresenceSessionId(input.clientId, input.chatId),
		userId: input.userId,
	});
	return true;
}

// v1 presence was keyed per (chat, client); v2 sessions are user-global. Fold the chat id
// into the compatibility session id so a legacy client reusing one clientId across chats
// holds independent leases and a delete for chat A cannot drop the chat B lease.
function legacyChatPresenceSessionId(clientId: string, chatId: string | undefined) {
	return chatId ? `legacy:${chatId}:${clientId}` : clientId;
}

export function projectPresenceSnapshots(input: {
	userIds: string[];
	sessionsByUser: Map<string, PresenceSessionRecord[]>;
	chatId?: string | null;
	available: boolean;
}): PresenceSnapshot[] {
	return input.userIds.map((userId) => {
		if (!input.available) {
			return {
				userId,
				status: "unknown",
				state: null,
				kind: null,
				...(input.chatId ? { chatStatus: "unknown" as const } : {}),
			};
		}

		const sessions = input.sessionsByUser.get(userId) ?? [];
		if (sessions.length === 0) {
			return {
				userId,
				status: "offline",
				state: null,
				kind: null,
				...(input.chatId ? { chatStatus: "offline" as const } : {}),
			};
		}

		const sorted = [...sessions].sort(
			(a, b) =>
				b.updatedAtMs - a.updatedAtMs || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
		);
		const visibleState = pickVisibleState(sorted);
		const visibleKind = sorted[0]?.kind ?? null;
		const activeInRequestedChat = input.chatId
			? sorted.some((session) => session.contextChatId === input.chatId && session.state === "active")
			: false;

		return {
			userId,
			status: "online",
			state: visibleState,
			kind: visibleKind,
			...(input.chatId
				? { chatStatus: activeInRequestedChat ? ("active_in_chat" as const) : ("online_elsewhere" as const) }
				: {}),
		};
	});
}

export function toChatPresenceResponse(response: PresenceSnapshotResponse, chatId: string): ChatPresenceResponse {
	return {
		chatId,
		expiresInSeconds: PRESENCE_LEASE_TTL_SECONDS,
		available: response.available,
		asOf: response.asOf,
		participants: response.snapshots.map((snapshot) => ({
			userId: snapshot.userId,
			status: snapshot.status,
			state: snapshot.state,
			kind: snapshot.kind,
			chatStatus: snapshot.chatStatus ?? (snapshot.status === "unknown" ? "unknown" : "offline"),
			lastSeenAt: null,
		})),
	};
}

export function signPresenceLeaseToken(input: {
	sessionId: string;
	userId: string;
	kind: PresenceKind;
	contextChatId?: string | null;
	nowMs?: number;
	ttlSeconds?: number;
}) {
	const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
	const payload: PresenceLeaseTokenPayload = {
		v: 1,
		sessionId: input.sessionId,
		userId: input.userId,
		kind: input.kind,
		contextChatId: input.contextChatId ?? null,
		iat: nowSeconds,
		exp: nowSeconds + (input.ttlSeconds ?? PRESENCE_TOKEN_TTL_SECONDS),
	};
	const encodedPayload = base64UrlEncode(JSON.stringify(payload));
	const signature = signTokenPayload(encodedPayload);
	return `${TOKEN_VERSION}.${encodedPayload}.${signature}`;
}

export function verifyPresenceLeaseToken(token: string, input: { sessionId: string; nowMs?: number }) {
	const parts = token.split(".");
	if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
	const [, encodedPayload, signature] = parts;
	if (!encodedPayload || !signature) return null;

	const expected = signTokenPayload(encodedPayload);
	if (!safeEqual(signature, expected)) return null;

	let payload: PresenceLeaseTokenPayload;
	try {
		payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as PresenceLeaseTokenPayload;
	} catch {
		return null;
	}

	if (
		payload.v !== 1 ||
		payload.sessionId !== input.sessionId ||
		typeof payload.userId !== "string" ||
		(payload.kind !== "web" && payload.kind !== "agent") ||
		(typeof payload.contextChatId !== "string" && payload.contextChatId !== null) ||
		typeof payload.exp !== "number"
	) {
		return null;
	}

	const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
	if (payload.exp <= nowSeconds) return null;
	return payload;
}

export function shouldRotatePresenceLeaseToken(payload: PresenceLeaseTokenPayload, nowMs = Date.now()) {
	const nowSeconds = Math.floor(nowMs / 1000);
	return payload.exp - nowSeconds <= PRESENCE_TOKEN_ROTATE_BEFORE_SECONDS;
}

export function addPresenceInvalidationListener(listener: (event: LocalPresenceEvent) => void) {
	ensurePresenceFanout();
	const wrapped = (event: Event) => {
		listener((event as CustomEvent<LocalPresenceEvent>).detail);
	};
	localPresenceTarget.addEventListener("presence", wrapped);
	return () => localPresenceTarget.removeEventListener("presence", wrapped);
}

/**
 * Invalidates live presence subscriptions whose visibility may depend on one
 * of these users. Local streams are notified synchronously; Redis fans the
 * same authorization marker to other server replicas. Streams reauthorize
 * before emitting their next snapshot, so a failed fanout cannot disclose a
 * newly-hidden peer (the periodic reconciliation is a second safety net).
 */
export async function invalidatePresenceAuthorization(userIds: string[]) {
	const uniqueUserIds = Array.from(new Set(userIds));
	const atMs = Date.now();
	for (const userId of uniqueUserIds) {
		broadcastLocalPresenceInvalidation({
			userId,
			atMs,
			source: "local",
			authorizationChanged: true,
		});
	}

	const commandClient = getRedisClient() as unknown as {
		send?: (command: string, args: string[]) => Promise<unknown>;
	};
	if (typeof commandClient?.send !== "function") return;
	try {
		await Promise.all(
			uniqueUserIds.map((userId) =>
				commandClient.send?.("PUBLISH", [
					PRESENCE_PUBSUB_CHANNEL,
					JSON.stringify({ userId, atMs, authorizationChanged: true }),
				]),
			),
		);
	} catch (error) {
		// Contact removal is authoritative in Postgres and must not fail because
		// advisory Redis fanout is degraded. Each emitted SSE snapshot still
		// reauthorizes, and periodic reconciliation closes idle stale streams.
		logPresenceDegraded("authorization-invalidation", error);
	}
}

export function incrementPresenceActiveStreams() {
	metrics.activeStreams++;
	logger.info("presence stream opened", { activeStreams: metrics.activeStreams });
}

export function decrementPresenceActiveStreams() {
	metrics.activeStreams = Math.max(0, metrics.activeStreams - 1);
	logger.info("presence stream closed", { activeStreams: metrics.activeStreams });
}

export function getPresenceMetrics() {
	return { ...metrics };
}

export function setPresenceAdapterForTest(adapter: PresenceAdapter | null) {
	adapterOverride = adapter;
}

export function resetPresenceFanoutForTest() {
	subscriberClient?.close?.();
	subscriberClient = null;
	subscriberStarted = false;
}

function getPresenceAdapter(): PresenceAdapter {
	return adapterOverride ?? new RedisPresenceAdapter();
}

function storeOptions(): PresenceStoreOptions {
	return {
		ttlSeconds: PRESENCE_LEASE_TTL_SECONDS,
		keyTtlSeconds: Math.max(PRESENCE_KEY_TTL_SECONDS, PRESENCE_LEASE_TTL_SECONDS * 2),
		maxSessionsPerUser: PRESENCE_MAX_SESSIONS_PER_USER,
	};
}

function pickVisibleState(sessions: PresenceSessionRecord[]): PresenceState {
	if (sessions.some((session) => session.state === "active")) return "active";
	if (sessions.some((session) => session.state === "idle")) return "idle";
	return "background";
}

function dedupeBoundedUserIds(userIds: string[]) {
	return Array.from(new Set(userIds.filter((userId) => typeof userId === "string" && userId.trim()))).slice(0, 100);
}

function presenceKeys(userId: string) {
	const tag = `{${userId}}`;
	return {
		sessions: `presence:v2:${tag}:sessions`,
		expiries: `presence:v2:${tag}:expiries`,
		revision: `presence:v2:${tag}:revision`,
	};
}

function parseSessionRecord(value: string) {
	try {
		const parsed = JSON.parse(value) as Partial<PresenceSessionRecord>;
		if (
			typeof parsed.sessionId !== "string" ||
			typeof parsed.userId !== "string" ||
			(parsed.kind !== "web" && parsed.kind !== "agent") ||
			(parsed.state !== "active" && parsed.state !== "idle" && parsed.state !== "background") ||
			(typeof parsed.contextChatId !== "string" && parsed.contextChatId !== null) ||
			typeof parsed.createdAtMs !== "number" ||
			typeof parsed.updatedAtMs !== "number" ||
			typeof parsed.expiresAtMs !== "number"
		) {
			return null;
		}
		return parsed as PresenceSessionRecord;
	} catch {
		return null;
	}
}

function getRedis() {
	return getRedisClient();
}

class RedisPresenceAdapter implements PresenceAdapter {
	async upsertSession(input: PresenceSessionRecord, options: PresenceStoreOptions) {
		const redis = requireRedis();
		const keys = presenceKeys(input.userId);
		const revision = await redisEval(
			redis,
			UPSERT_SESSION_LUA,
			[keys.sessions, keys.expiries, keys.revision],
			[
				String(input.updatedAtMs),
				input.sessionId,
				JSON.stringify(input),
				String(input.expiresAtMs),
				String(options.keyTtlSeconds),
				String(options.maxSessionsPerUser),
				PRESENCE_PUBSUB_CHANNEL,
				input.userId,
			],
		);
		return { changed: Number(revision) > 0 };
	}

	async deleteSession(input: { userId: string; sessionId: string; nowMs: number }, options: PresenceStoreOptions) {
		const redis = requireRedis();
		const keys = presenceKeys(input.userId);
		const revision = await redisEval(
			redis,
			DELETE_SESSION_LUA,
			[keys.sessions, keys.expiries, keys.revision],
			[String(input.nowMs), input.sessionId, String(options.keyTtlSeconds), PRESENCE_PUBSUB_CHANNEL, input.userId],
		);
		return { changed: Number(revision) > 0 };
	}

	async readUsersSessions(input: { userIds: string[]; nowMs: number }, options: PresenceStoreOptions) {
		const redis = requireRedis();
		// User keys are deliberately hash-tagged per user so every atomic script stays local to one user.
		// Dispatch all bounded reads in the same tick: Bun's Redis client auto-pipelines
		// concurrent commands, keeping this to one network round trip without a cross-slot Lua script.
		const entries = await Promise.all(
			input.userIds.map(async (userId) => {
				const keys = presenceKeys(userId);
				const values = await redisEval(
					redis,
					READ_USER_SESSIONS_LUA,
					[keys.sessions, keys.expiries, keys.revision],
					[String(input.nowMs), String(options.keyTtlSeconds), PRESENCE_PUBSUB_CHANNEL, userId],
				);
				return [userId, parseSessionRecords(values)] as const;
			}),
		);
		return new Map(entries);
	}
}

function parseSessionRecords(values: unknown) {
	if (!Array.isArray(values)) return [];
	return values.flatMap((value) => {
		const parsed = typeof value === "string" ? parseSessionRecord(value) : null;
		return parsed ? [parsed] : [];
	});
}

function requireRedis() {
	const redis = getRedis();
	if (!redis) throw new PresenceUnavailableError("Redis unavailable");
	return redis;
}

async function redisEval(redis: RedisClient, script: string, keys: string[], args: string[]) {
	const commandClient = redis as unknown as {
		send?: (command: string, args: string[]) => Promise<unknown>;
		eval?: (script: string, keyCount: number, ...args: string[]) => Promise<unknown>;
	};
	if (typeof commandClient.send === "function") {
		return commandClient.send("EVAL", [script, String(keys.length), ...keys, ...args]);
	}
	if (typeof commandClient.eval === "function") {
		return commandClient.eval(script, keys.length, ...keys, ...args);
	}
	throw new PresenceUnavailableError("Redis client does not support EVAL");
}

function logPresenceDegraded(operation: string, error: unknown) {
	metrics.degradedOperations++;
	logger.warn("presence degraded", {
		operation,
		...serializeError(error),
		degradedOperations: metrics.degradedOperations,
	});
}

function broadcastLocalPresenceInvalidation(event: LocalPresenceEvent) {
	localPresenceTarget.dispatchEvent(new CustomEvent("presence", { detail: event }));
}

type RedisPubSubClient = {
	subscribe?: (channel: string, listener: (message: string, channel?: string) => void) => Promise<unknown> | unknown;
	close?: () => void;
};

function ensurePresenceFanout() {
	if (subscriberStarted || process.env.NODE_ENV === "test") return;
	subscriberStarted = true;
	const redisUrl = process.env.REDIS_URL;
	const RedisCtor = (globalThis as unknown as { Bun?: { RedisClient?: new (url: string) => RedisPubSubClient } }).Bun
		?.RedisClient;
	if (!redisUrl || !RedisCtor) return;
	try {
		subscriberClient = new RedisCtor(redisUrl);
		if (typeof subscriberClient.subscribe !== "function") return;
		void subscriberClient.subscribe(PRESENCE_PUBSUB_CHANNEL, (message) => {
			try {
				const parsed = JSON.parse(message) as {
					userId?: string;
					revision?: number;
					atMs?: number;
					authorizationChanged?: boolean;
				};
				if (!parsed.userId) return;
				const nowMs = Date.now();
				metrics.fanoutLagMs = typeof parsed.atMs === "number" ? Math.max(0, nowMs - parsed.atMs) : 0;
				broadcastLocalPresenceInvalidation({
					userId: parsed.userId,
					revision: parsed.revision,
					atMs: parsed.atMs ?? nowMs,
					source: "redis",
					authorizationChanged: parsed.authorizationChanged === true,
				});
			} catch (error) {
				logger.warn("presence fanout message ignored", serializeError(error));
			}
		});
	} catch (error) {
		logPresenceDegraded("fanout-subscribe", error);
	}
}

function signTokenPayload(encodedPayload: string) {
	return createHmac("sha256", presenceTokenSecret()).update(encodedPayload).digest("base64url");
}

function presenceTokenSecret() {
	const secret = process.env.PRESENCE_TOKEN_SECRET ?? process.env.BETTER_AUTH_SECRET;
	if (secret?.trim()) return secret;
	if (process.env.NODE_ENV !== "production") return "dev-presence-token-secret";
	throw new Error("PRESENCE_TOKEN_SECRET or BETTER_AUTH_SECRET is required for presence lease tokens");
}

function safeEqual(a: string, b: string) {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

function base64UrlEncode(value: string) {
	return Buffer.from(value, "utf8").toString("base64url");
}

function positiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

class PresenceUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PresenceUnavailableError";
	}
}
