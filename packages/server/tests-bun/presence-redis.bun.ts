import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RedisMemoryServer } from "redis-memory-server";
import {
	createPresenceSession,
	deletePresenceSession,
	queryPresenceSnapshots,
	setPresenceAdapterForTest,
	upsertPresenceSession,
} from "@/lib/presence";
import { closeRedisClient, getRedisClient } from "@/lib/redis";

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
