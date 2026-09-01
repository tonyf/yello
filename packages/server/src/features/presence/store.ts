import { logger, serializeError } from "@server/infra/logger";
import { getRedisClient } from "@server/infra/redis";
import type { RedisClient } from "bun";

/**
 * Redis persistence for ephemeral presence sessions.
 *
 * Each agent owns two Redis keys using the same hash tag:
 *
 *   presence:v2:{agentId}:sessions
 *   presence:v2:{agentId}:expiries
 *
 * `sessions` is a hash:
 *
 *   sessionId -> serialized PresenceSessionRecord
 *
 * `expiries` is a sorted set:
 *
 *   sessionId -> expiresAtMs
 *
 * The shared `{agentId}` hash tag keeps both keys in the same Redis Cluster
 * slot, allowing each agent mutation/read to remain atomic inside Lua.
 *
 * This module intentionally does NOT own:
 *
 * - access control
 * - public presence projection
 * - Redis Pub/Sub fanout
 * - SSE delivery
 *
 * Its responsibility is limited to maintaining and reading session state.
 */

export type PresenceState = "active" | "background" | "idle";

export type PresenceSessionRecord = {
	sessionId: string;
	agentId: string;
	state: PresenceState;
	createdAtMs: number;
	updatedAtMs: number;
	expiresAtMs: number;
};

export type PresenceStoreOptions = {
	/**
	 * Retention for the Redis keys themselves.
	 *
	 * Individual session validity is governed by expiresAtMs.
	 */
	keyTtlSeconds: number;

	/**
	 * Maximum concurrently retained sessions for one agent.
	 */
	maxSessionsPerAgent: number;
};

/**
 * Persistence seam used by the presence service.
 *
 * Production uses RedisPresenceAdapter; tests may provide a simpler in-memory
 * implementation.
 *
 * `changed` means the externally observable presence may have changed and the
 * caller should notify presence watchers. Adapters may omit the result, in
 * which case callers conservatively treat the operation as changed.
 */
export type PresenceAdapter = {
	upsertSession(input: PresenceSessionRecord, options: PresenceStoreOptions): Promise<{ changed: boolean } | void>;

	deleteSession(
		input: {
			agentId: string;
			sessionId: string;
			nowMs: number;
		},
		options: PresenceStoreOptions,
	): Promise<{ changed: boolean } | void>;

	readAgentsSessions(
		input: {
			agentIds: string[];
			nowMs: number;
		},
		options: PresenceStoreOptions,
	): Promise<Map<string, PresenceSessionRecord[]>>;
};

/**
 * Atomically:
 *
 * 1. remove expired sessions
 * 2. create or renew the requested session
 * 3. enforce the per-agent session bound
 * 4. refresh Redis key retention
 *
 * Returns 1 when the externally visible presence may have changed.
 *
 * Pure heartbeat renewals that only extend expiration return 0 so the service
 * can avoid unnecessary SSE invalidations.
 */
const UPSERT_SESSION_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]

local nowMs = tonumber(ARGV[1])
local sessionId = ARGV[2]
local entryJson = ARGV[3]
local expiresAtMs = tonumber(ARGV[4])
local keyTtlSeconds = tonumber(ARGV[5])
local maxSessions = tonumber(ARGV[6])

local changed = false

local expired = redis.call(
	"ZRANGEBYSCORE",
	expiriesKey,
	"-inf",
	nowMs
)

if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
	changed = true
end

local existing = redis.call(
	"HGET",
	sessionsKey,
	sessionId
)

if existing then
	local old = cjson.decode(existing)
	local entry = cjson.decode(entryJson)

	entry.createdAtMs = old.createdAtMs

	if old.state ~= entry.state then
		changed = true
	end

	entryJson = cjson.encode(entry)
else
	changed = true

	local count = redis.call(
		"HLEN",
		sessionsKey
	)

	if count >= maxSessions then
		local toRemove = redis.call(
			"ZRANGE",
			expiriesKey,
			0,
			count - maxSessions
		)

		if #toRemove > 0 then
			redis.call(
				"HDEL",
				sessionsKey,
				unpack(toRemove)
			)

			redis.call(
				"ZREM",
				expiriesKey,
				unpack(toRemove)
			)
		end
	end
end

redis.call(
	"HSET",
	sessionsKey,
	sessionId,
	entryJson
)

redis.call(
	"ZADD",
	expiriesKey,
	expiresAtMs,
	sessionId
)

redis.call(
	"EXPIRE",
	sessionsKey,
	keyTtlSeconds
)

redis.call(
	"EXPIRE",
	expiriesKey,
	keyTtlSeconds
)

if changed then
	return 1
end

return 0
`;

/**
 * Atomically prune expired sessions and remove one explicit session.
 *
 * Returns 1 when anything was removed, meaning the aggregate presence may
 * have changed.
 */
const DELETE_SESSION_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]

local nowMs = tonumber(ARGV[1])
local sessionId = ARGV[2]
local keyTtlSeconds = tonumber(ARGV[3])

local changed = false

local expired = redis.call(
	"ZRANGEBYSCORE",
	expiriesKey,
	"-inf",
	nowMs
)

if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
	changed = true
end

local removed = redis.call(
	"HDEL",
	sessionsKey,
	sessionId
)

redis.call(
	"ZREM",
	expiriesKey,
	sessionId
)

if removed > 0 then
	changed = true
end

if redis.call("HLEN", sessionsKey) > 0 then
	redis.call(
		"EXPIRE",
		sessionsKey,
		keyTtlSeconds
	)

	redis.call(
		"EXPIRE",
		expiriesKey,
		keyTtlSeconds
	)
end

if changed then
	return 1
end

return 0
`;

/**
 * Atomically prune expired sessions before returning the remaining records.
 *
 * Reads therefore perform lazy expiry cleanup; no separate background sweeper
 * is required for correctness.
 */
const READ_AGENT_SESSIONS_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]

local nowMs = tonumber(ARGV[1])
local keyTtlSeconds = tonumber(ARGV[2])

local expired = redis.call(
	"ZRANGEBYSCORE",
	expiriesKey,
	"-inf",
	nowMs
)

if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
end

local values = redis.call(
	"HVALS",
	sessionsKey
)

if #values > 0 then
	redis.call(
		"EXPIRE",
		sessionsKey,
		keyTtlSeconds
	)

	redis.call(
		"EXPIRE",
		expiriesKey,
		keyTtlSeconds
	)
end

return values
`;

/**
 * Production PresenceAdapter backed by Redis.
 *
 * Operations are atomic per agent. Multi-agent reads dispatch one Lua command
 * per agent concurrently; Bun's Redis client may pipeline those commands.
 */
export class RedisPresenceAdapter implements PresenceAdapter {
	async upsertSession(input: PresenceSessionRecord, options: PresenceStoreOptions) {
		const keys = presenceKeys(input.agentId);

		const changed = await redisEval(
			requireRedis(),
			UPSERT_SESSION_LUA,
			[keys.sessions, keys.expiries],
			[
				String(input.updatedAtMs),
				input.sessionId,
				JSON.stringify(input),
				String(input.expiresAtMs),
				String(options.keyTtlSeconds),
				String(options.maxSessionsPerAgent),
			],
		);

		return {
			changed: Number(changed) > 0,
		};
	}

	async deleteSession(
		input: {
			agentId: string;
			sessionId: string;
			nowMs: number;
		},
		options: PresenceStoreOptions,
	) {
		const keys = presenceKeys(input.agentId);

		const changed = await redisEval(
			requireRedis(),
			DELETE_SESSION_LUA,
			[keys.sessions, keys.expiries],
			[String(input.nowMs), input.sessionId, String(options.keyTtlSeconds)],
		);

		return {
			changed: Number(changed) > 0,
		};
	}

	async readAgentsSessions(
		input: {
			agentIds: string[];
			nowMs: number;
		},
		options: PresenceStoreOptions,
	) {
		const entries = await Promise.all(
			input.agentIds.map(async (agentId) => {
				const keys = presenceKeys(agentId);

				const values = await redisEval(
					requireRedis(),
					READ_AGENT_SESSIONS_LUA,
					[keys.sessions, keys.expiries],
					[String(input.nowMs), String(options.keyTtlSeconds)],
				);

				return [agentId, parseSessionRecords(values)] as const;
			}),
		);

		return new Map(entries);
	}
}

/**
 * Log a degraded presence operation without throwing presence-specific
 * infrastructure details into API responses.
 */
export function logPresenceDegraded(operation: string, error: unknown) {
	logger.warn("presence degraded", {
		operation,
		...serializeError(error),
	});
}

/**
 * Build the two Redis keys belonging to one agent.
 *
 * The `{agentId}` portion is a Redis Cluster hash tag, guaranteeing both keys
 * occupy the same cluster slot and may safely participate in one Lua script.
 */
function presenceKeys(agentId: string) {
	const tag = `{${agentId}}`;

	return {
		sessions: `presence:v2:${tag}:sessions`,
		expiries: `presence:v2:${tag}:expiries`,
	};
}

/**
 * Decode Redis hash values defensively.
 *
 * Invalid records are ignored rather than allowing malformed ephemeral state
 * to break the entire presence query.
 */
function parseSessionRecords(values: unknown): PresenceSessionRecord[] {
	if (!Array.isArray(values)) {
		return [];
	}

	return values.flatMap((value) => {
		if (typeof value !== "string") {
			return [];
		}

		try {
			const parsed = JSON.parse(value) as Partial<PresenceSessionRecord>;

			if (
				typeof parsed.sessionId !== "string" ||
				typeof parsed.agentId !== "string" ||
				!(parsed.state === "active" || parsed.state === "idle" || parsed.state === "background") ||
				typeof parsed.createdAtMs !== "number" ||
				typeof parsed.updatedAtMs !== "number" ||
				typeof parsed.expiresAtMs !== "number"
			) {
				return [];
			}

			return [parsed as PresenceSessionRecord];
		} catch {
			return [];
		}
	});
}

function requireRedis() {
	const redis = getRedisClient();

	if (!redis) {
		throw new Error("Redis unavailable");
	}

	return redis;
}

/**
 * Compatibility wrapper around the Redis EVAL operation.
 *
 * Some Bun Redis client versions expose generic `send`, while others expose
 * an `eval` helper. Presence storage only depends on this small interface.
 */
async function redisEval(redis: RedisClient, script: string, keys: string[], args: string[]) {
	const client = redis as unknown as {
		send?: (command: string, args: string[]) => Promise<unknown>;

		eval?: (script: string, keyCount: number, ...args: string[]) => Promise<unknown>;
	};

	if (typeof client.send === "function") {
		return client.send("EVAL", [script, String(keys.length), ...keys, ...args]);
	}

	if (typeof client.eval === "function") {
		return client.eval(script, keys.length, ...keys, ...args);
	}

	throw new Error("Redis client does not support EVAL");
}
