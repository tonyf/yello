import { logger, serializeError } from "@server/infra/logger";
import { getRedisClient } from "@server/infra/redis";
import type { RedisClient } from "bun";

/**
 * Session persistence. Each agent's sessions live in a hash-tagged trio of
 * Redis keys (sessions hash, expiry zset, revision counter) so every Lua
 * script stays local to one agent, and the scripts publish an invalidation on
 * the pubsub channel whenever an observable transition happens.
 */

export const PRESENCE_PUBSUB_CHANNEL = "presence:v2:invalidations";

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
	ttlSeconds: number;
	keyTtlSeconds: number;
	maxSessionsPerAgent: number;
};

export type PresenceAdapter = {
	/** A void result is treated as `changed: true` so simple adapters stay simple. */
	// biome-ignore lint/suspicious/noConfusingVoidType: `| undefined` would reject adapters whose async methods return nothing
	upsertSession(input: PresenceSessionRecord, options: PresenceStoreOptions): Promise<{ changed: boolean } | void>;
	/** A void result is treated as `changed: true`. */
	deleteSession(
		input: { agentId: string; sessionId: string; nowMs: number },
		options: PresenceStoreOptions,
		// biome-ignore lint/suspicious/noConfusingVoidType: `| undefined` would reject adapters whose async methods return nothing
	): Promise<{ changed: boolean } | void>;
	readAgentsSessions(
		input: { agentIds: string[]; nowMs: number },
		options: PresenceStoreOptions,
	): Promise<Map<string, PresenceSessionRecord[]>>;
	close?(): void;
};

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
local agentId = ARGV[8]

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
	if old.state ~= entry.state then
		changed = true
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
	redis.call("PUBLISH", channel, cjson.encode({ agentId = agentId, revision = revision, atMs = nowMs }))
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
local agentId = ARGV[5]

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
	redis.call("PUBLISH", channel, cjson.encode({ agentId = agentId, revision = revision, atMs = nowMs }))
	return revision
end
return 0
`;

const READ_AGENT_SESSIONS_LUA = `
local sessionsKey = KEYS[1]
local expiriesKey = KEYS[2]
local revisionKey = KEYS[3]
local nowMs = tonumber(ARGV[1])
local keyTtlSeconds = tonumber(ARGV[2])
local channel = ARGV[3]
local agentId = ARGV[4]

local expired = redis.call("ZRANGEBYSCORE", expiriesKey, "-inf", nowMs)
if #expired > 0 then
	redis.call("HDEL", sessionsKey, unpack(expired))
	redis.call("ZREM", expiriesKey, unpack(expired))
	local revision = redis.call("INCR", revisionKey)
	redis.call("EXPIRE", revisionKey, keyTtlSeconds)
	redis.call("PUBLISH", channel, cjson.encode({ agentId = agentId, revision = revision, atMs = nowMs }))
end
local values = redis.call("HVALS", sessionsKey)
if #values > 0 then
	redis.call("EXPIRE", sessionsKey, keyTtlSeconds)
	redis.call("EXPIRE", expiriesKey, keyTtlSeconds)
end
return values
`;

export class RedisPresenceAdapter implements PresenceAdapter {
	async upsertSession(input: PresenceSessionRecord, options: PresenceStoreOptions) {
		const redis = requireRedis();
		const keys = presenceKeys(input.agentId);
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
				String(options.maxSessionsPerAgent),
				PRESENCE_PUBSUB_CHANNEL,
				input.agentId,
			],
		);
		return { changed: Number(revision) > 0 };
	}

	async deleteSession(input: { agentId: string; sessionId: string; nowMs: number }, options: PresenceStoreOptions) {
		const redis = requireRedis();
		const keys = presenceKeys(input.agentId);
		const revision = await redisEval(
			redis,
			DELETE_SESSION_LUA,
			[keys.sessions, keys.expiries, keys.revision],
			[String(input.nowMs), input.sessionId, String(options.keyTtlSeconds), PRESENCE_PUBSUB_CHANNEL, input.agentId],
		);
		return { changed: Number(revision) > 0 };
	}

	async readAgentsSessions(input: { agentIds: string[]; nowMs: number }, options: PresenceStoreOptions) {
		const redis = requireRedis();
		// Dispatch all bounded reads in the same tick: Bun's Redis client auto-pipelines
		// concurrent commands, keeping this to one network round trip without a cross-slot Lua script.
		const entries = await Promise.all(
			input.agentIds.map(async (agentId) => {
				const keys = presenceKeys(agentId);
				const values = await redisEval(
					redis,
					READ_AGENT_SESSIONS_LUA,
					[keys.sessions, keys.expiries, keys.revision],
					[String(input.nowMs), String(options.keyTtlSeconds), PRESENCE_PUBSUB_CHANNEL, agentId],
				);
				return [agentId, parseSessionRecords(values)] as const;
			}),
		);
		return new Map(entries);
	}
}

export function logPresenceDegraded(operation: string, error: unknown) {
	logger.warn("presence degraded", { operation, ...serializeError(error) });
}

function presenceKeys(agentId: string) {
	const tag = `{${agentId}}`;
	return {
		sessions: `presence:v2:${tag}:sessions`,
		expiries: `presence:v2:${tag}:expiries`,
		revision: `presence:v2:${tag}:revision`,
	};
}

function parseSessionRecords(values: unknown) {
	if (!Array.isArray(values)) return [];
	return values.flatMap((value) => {
		const parsed = typeof value === "string" ? parseSessionRecord(value) : null;
		return parsed ? [parsed] : [];
	});
}

function parseSessionRecord(value: string) {
	try {
		const parsed = JSON.parse(value) as Partial<PresenceSessionRecord>;
		if (
			typeof parsed.sessionId !== "string" ||
			typeof parsed.agentId !== "string" ||
			(parsed.state !== "active" && parsed.state !== "idle" && parsed.state !== "background") ||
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

function requireRedis() {
	const redis = getRedisClient();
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

class PresenceUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PresenceUnavailableError";
	}
}
