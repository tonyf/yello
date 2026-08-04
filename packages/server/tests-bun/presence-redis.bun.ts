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
		const active = await createPresenceSession({
			userId: "redis-user-1",
			kind: "web",
			state: "active",
			context: { chatId: "chat-1" },
			nowMs,
		});
		const background = await createPresenceSession({
			userId: "redis-user-1",
			kind: "agent",
			state: "background",
			context: { chatId: "chat-2" },
			nowMs: nowMs + 1,
		});

		const online = await queryPresenceSnapshots({
			userIds: ["redis-user-1", "redis-user-2"],
			chatId: "chat-1",
			nowMs: nowMs + 2,
		});
		expect(online).toMatchObject({
			available: true,
			snapshots: [
				{
					userId: "redis-user-1",
					status: "online",
					state: "active",
					chatStatus: "active_in_chat",
				},
				{
					userId: "redis-user-2",
					status: "offline",
					chatStatus: "offline",
				},
			],
		});

		await upsertPresenceSession({
			sessionId: active.sessionId,
			userId: "redis-user-1",
			kind: "web",
			state: "idle",
			context: { chatId: "chat-2" },
			nowMs: nowMs + 3,
		});
		const moved = await queryPresenceSnapshots({
			userIds: ["redis-user-1"],
			chatId: "chat-1",
			nowMs: nowMs + 4,
		});
		expect(moved.snapshots[0]).toMatchObject({
			status: "online",
			state: "idle",
			chatStatus: "online_elsewhere",
		});

		await deletePresenceSession({ sessionId: active.sessionId, userId: "redis-user-1", nowMs: nowMs + 5 });
		await deletePresenceSession({ sessionId: background.sessionId, userId: "redis-user-1", nowMs: nowMs + 6 });
		const offline = await queryPresenceSnapshots({ userIds: ["redis-user-1"], nowMs: nowMs + 7 });
		expect(offline.snapshots[0]?.status).toBe("offline");
	});

	test("publishes invalidations only for observable transitions, not steady-state renewals", async () => {
		const nowMs = Date.now();
		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const revisionKey = "presence:v2:{redis-renewal-user}:revision";
		const sessionsKey = "presence:v2:{redis-renewal-user}:sessions";

		const lease = await createPresenceSession({
			userId: "redis-renewal-user",
			kind: "web",
			state: "active",
			context: { chatId: "chat-1" },
			nowMs,
		});
		const createdRevision = Number(await redis.send("GET", [revisionKey]));
		const createdEntry = JSON.parse((await redis.send("HGET", [sessionsKey, lease.sessionId])) as string) as {
			createdAtMs: number;
		};

		// Same state and context: a pure TTL refresh must not bump the revision or republish.
		await upsertPresenceSession({
			sessionId: lease.sessionId,
			userId: "redis-renewal-user",
			kind: "web",
			state: "active",
			context: { chatId: "chat-1" },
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
			userId: "redis-renewal-user",
			kind: "web",
			state: "idle",
			context: { chatId: "chat-1" },
			nowMs: nowMs + 2_000,
		});
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(createdRevision + 1);

		// A context switch is observable too.
		await upsertPresenceSession({
			sessionId: lease.sessionId,
			userId: "redis-renewal-user",
			kind: "web",
			state: "idle",
			context: { chatId: "chat-2" },
			nowMs: nowMs + 3_000,
		});
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(createdRevision + 2);

		// Deleting a missing session is a no-op and must not bump the revision.
		await deletePresenceSession({ sessionId: "missing", userId: "redis-renewal-user", nowMs: nowMs + 4_000 });
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(createdRevision + 2);
	});

	test("publishes when a renewal changes the aggregate visible kind", async () => {
		const nowMs = Date.now();
		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const revisionKey = "presence:v2:{redis-kind-user}:revision";

		const webLease = await createPresenceSession({
			userId: "redis-kind-user",
			kind: "web",
			state: "idle",
			nowMs,
		});
		await createPresenceSession({
			userId: "redis-kind-user",
			kind: "agent",
			state: "idle",
			nowMs: nowMs + 1,
		});

		const before = await queryPresenceSnapshots({ userIds: ["redis-kind-user"], nowMs: nowMs + 2 });
		expect(before.snapshots[0]?.kind).toBe("agent");
		const beforeRevision = Number(await redis.send("GET", [revisionKey]));

		await upsertPresenceSession({
			sessionId: webLease.sessionId,
			userId: "redis-kind-user",
			kind: "web",
			state: "idle",
			nowMs: nowMs + 3,
		});

		const after = await queryPresenceSnapshots({ userIds: ["redis-kind-user"], nowMs: nowMs + 4 });
		expect(after.snapshots[0]?.kind).toBe("web");
		const changedRevision = Number(await redis.send("GET", [revisionKey]));
		expect(changedRevision).toBe(beforeRevision + 1);

		// Once this session is already the aggregate winner, its next pure renewal
		// is again unobservable and should not fan out.
		await upsertPresenceSession({
			sessionId: webLease.sessionId,
			userId: "redis-kind-user",
			kind: "web",
			state: "idle",
			nowMs: nowMs + 5,
		});
		expect(Number(await redis.send("GET", [revisionKey]))).toBe(changedRevision);
	});

	test("publishes when delete prunes expired sessions even if its target is absent", async () => {
		const nowMs = Date.now();
		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const revisionKey = "presence:v2:{redis-delete-prune-user}:revision";
		const sessionsKey = "presence:v2:{redis-delete-prune-user}:sessions";

		await createPresenceSession({
			userId: "redis-delete-prune-user",
			kind: "web",
			state: "active",
			nowMs,
		});
		const beforeRevision = Number(await redis.send("GET", [revisionKey]));

		await deletePresenceSession({
			sessionId: "missing",
			userId: "redis-delete-prune-user",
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
				userId: "redis-capped-user",
				kind: "agent",
				state: "active",
				nowMs: nowMs + index,
			});
		}

		const redis = getRedisClient();
		if (!redis) throw new Error("Expected the Bun Redis client");
		const sessionCount = await redis.send("HLEN", ["presence:v2:{redis-capped-user}:sessions"]);
		expect(sessionCount).toBe(8);

		await upsertPresenceSession({
			sessionId: "already-expired",
			userId: "redis-expired-user",
			kind: "web",
			state: "active",
			nowMs: nowMs - 61_000,
		});
		const expired = await queryPresenceSnapshots({ userIds: ["redis-expired-user"], nowMs });
		expect(expired).toMatchObject({ available: true, snapshots: [{ status: "offline" }] });
	});
});
