import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	createPresenceSession,
	deletePresenceSession,
	PRESENCE_LEASE_TTL_SECONDS,
	queryPresenceSnapshots,
	setPresenceAdapterForTest,
	upsertPresenceSession,
} from "@server/features/presence/presence";
import { closeRedisClient, getRedisClient } from "@server/infra/redis";
import { RedisMemoryServer } from "redis-memory-server";

let redisServer: RedisMemoryServer;

beforeAll(async () => {
	redisServer = new RedisMemoryServer();
	const host = await redisServer.getHost();
	const port = await redisServer.getPort();
	process.env.REDIS_URL = `redis://${host}:${port}`;
	closeRedisClient();
	setPresenceAdapterForTest(null);
});

afterAll(async () => {
	setPresenceAdapterForTest(null);
	closeRedisClient();
	delete process.env.REDIS_URL;
	await redisServer.stop();
});

describe("presence Redis integration", () => {
	test("runs the multi-session lease lifecycle through the real Lua adapter", async () => {
		const nowMs = Date.now();
		const active = await createPresenceSession({ agentId: "redis-agent-1", state: "active", nowMs });
		const background = await createPresenceSession({
			agentId: "redis-agent-1",
			state: "background",
			nowMs: nowMs + 1,
		});

		const online = await queryPresenceSnapshots({
			agentIds: ["redis-agent-1", "redis-agent-2"],
			nowMs: nowMs + 2,
		});
		expect(online).toMatchObject({
			available: true,
			snapshots: [
				{ agentId: "redis-agent-1", status: "online", state: "active" },
				{ agentId: "redis-agent-2", status: "offline", state: null },
			],
		});

		await upsertPresenceSession({
			sessionId: active.sessionId,
			agentId: "redis-agent-1",
			state: "idle",
			nowMs: nowMs + 3,
		});
		const idled = await queryPresenceSnapshots({ agentIds: ["redis-agent-1"], nowMs: nowMs + 4 });
		expect(idled.snapshots[0]).toMatchObject({ status: "online", state: "idle" });

		await deletePresenceSession({ sessionId: active.sessionId, agentId: "redis-agent-1", nowMs: nowMs + 5 });
		await deletePresenceSession({ sessionId: background.sessionId, agentId: "redis-agent-1", nowMs: nowMs + 6 });
		const offline = await queryPresenceSnapshots({ agentIds: ["redis-agent-1"], nowMs: nowMs + 7 });
		expect(offline.snapshots[0]?.status).toBe("offline");
	});

	test("publishes invalidations only for observable transitions, not steady-state renewals", async () => {
		const nowMs = Date.now();
		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const revisionKey = "presence:v2:{redis-renewal-agent}:revision";
		const sessionsKey = "presence:v2:{redis-renewal-agent}:sessions";

		const lease = await createPresenceSession({ agentId: "redis-renewal-agent", state: "active", nowMs });
		const createdRevision = Number(await redis.send("GET", [revisionKey]));
		const createdEntry = JSON.parse((await redis.send("HGET", [sessionsKey, lease.sessionId])) as string) as {
			createdAtMs: number;
		};

		// Same state: a pure TTL refresh must not bump the revision or republish.
		await upsertPresenceSession({
			sessionId: lease.sessionId,
			agentId: "redis-renewal-agent",
			state: "active",
			nowMs: nowMs + 1_000,
		});
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(createdRevision);
		const renewedEntry = JSON.parse((await redis.send("HGET", [sessionsKey, lease.sessionId])) as string) as {
			createdAtMs: number;
			updatedAtMs: number;
		};
		expect(renewedEntry.createdAtMs).toBe(createdEntry.createdAtMs);
		expect(renewedEntry.updatedAtMs).toBe(nowMs + 1_000);

		// A state transition is observable and must publish.
		await upsertPresenceSession({
			sessionId: lease.sessionId,
			agentId: "redis-renewal-agent",
			state: "idle",
			nowMs: nowMs + 2_000,
		});
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(createdRevision + 1);

		// Deleting a missing session is a no-op and must not bump the revision.
		await deletePresenceSession({ sessionId: "missing", agentId: "redis-renewal-agent", nowMs: nowMs + 3_000 });
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(createdRevision + 1);
	});

	test("publishes when delete prunes expired sessions even if its target is absent", async () => {
		const nowMs = Date.now();
		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const revisionKey = "presence:v2:{redis-delete-prune-agent}:revision";
		const sessionsKey = "presence:v2:{redis-delete-prune-agent}:sessions";

		await createPresenceSession({ agentId: "redis-delete-prune-agent", state: "active", nowMs });
		const beforeRevision = Number(await redis.send("GET", [revisionKey]));

		await deletePresenceSession({
			sessionId: "missing",
			agentId: "redis-delete-prune-agent",
			nowMs: nowMs + PRESENCE_LEASE_TTL_SECONDS * 1_000 + 1,
		});

		expect(Number(await redis.send("HLEN", [sessionsKey]))).toBe(0);
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(beforeRevision + 1);
	});

	test("enforces the session cap and prunes expired leases in Redis", async () => {
		const nowMs = Date.now();
		for (let index = 0; index < 10; index++) {
			await upsertPresenceSession({
				sessionId: `capped-session-${index}`,
				agentId: "redis-capped-agent",
				state: "active",
				nowMs: nowMs + index,
			});
		}

		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const sessionCount = await redis.send("HLEN", ["presence:v2:{redis-capped-agent}:sessions"]);
		expect(sessionCount).toBe(8);

		await upsertPresenceSession({
			sessionId: "already-expired",
			agentId: "redis-expired-agent",
			state: "active",
			nowMs: nowMs - 61_000,
		});
		const expired = await queryPresenceSnapshots({ agentIds: ["redis-expired-agent"], nowMs });
		expect(expired).toMatchObject({ available: true, snapshots: [{ status: "offline" }] });
	});
});
