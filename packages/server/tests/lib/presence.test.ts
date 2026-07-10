import { afterEach, describe, expect, test, vi } from "vitest";
import {
	clearChatPresence,
	createPresenceSession,
	deletePresenceSession,
	type PresenceAdapter,
	type PresenceSessionRecord,
	projectPresenceSnapshots,
	queryPresenceSnapshots,
	setPresenceAdapterForTest,
	shouldRotatePresenceLeaseToken,
	signPresenceLeaseToken,
	upsertChatPresence,
	upsertPresenceSession,
	verifyPresenceLeaseToken,
} from "@/lib/presence";

class MemoryPresenceAdapter implements PresenceAdapter {
	readonly sessions = new Map<string, Map<string, PresenceSessionRecord>>();

	async upsertSession(input: PresenceSessionRecord, options: { maxSessionsPerUser: number }) {
		const userSessions = this.sessions.get(input.userId) ?? new Map<string, PresenceSessionRecord>();
		this.sessions.set(input.userId, userSessions);
		this.prune(input.userId, input.updatedAtMs);
		if (!userSessions.has(input.sessionId) && userSessions.size >= options.maxSessionsPerUser) {
			const oldest = [...userSessions.values()].sort((a, b) => a.expiresAtMs - b.expiresAtMs)[0];
			if (oldest) userSessions.delete(oldest.sessionId);
		}
		userSessions.set(input.sessionId, input);
	}

	async deleteSession(input: { userId: string; sessionId: string; nowMs: number }) {
		this.prune(input.userId, input.nowMs);
		this.sessions.get(input.userId)?.delete(input.sessionId);
	}

	async readUsersSessions(input: { userIds: string[]; nowMs: number }) {
		return new Map(
			input.userIds.map((userId) => {
				this.prune(userId, input.nowMs);
				return [userId, [...(this.sessions.get(userId)?.values() ?? [])]];
			}),
		);
	}

	private prune(userId: string, nowMs: number) {
		const userSessions = this.sessions.get(userId);
		if (!userSessions) return;
		for (const session of userSessions.values()) {
			if (session.expiresAtMs <= nowMs) userSessions.delete(session.sessionId);
		}
	}
}

afterEach(() => {
	setPresenceAdapterForTest(null);
	delete process.env.PRESENCE_TOKEN_SECRET;
	delete process.env.BETTER_AUTH_SECRET;
});

describe("presence projections", () => {
	test("aggregates multi-session state priority without exposing counts", () => {
		const sessions = new Map([
			[
				"user-1",
				[
					record({ sessionId: "s1", userId: "user-1", state: "background", updatedAtMs: 100 }),
					record({ sessionId: "s2", userId: "user-1", state: "idle", updatedAtMs: 200 }),
					record({ sessionId: "s3", userId: "user-1", state: "active", updatedAtMs: 150 }),
				],
			],
		]);

		expect(
			projectPresenceSnapshots({
				userIds: ["user-1"],
				sessionsByUser: sessions,
				chatId: null,
				available: true,
			}),
		).toEqual([
			{
				userId: "user-1",
				status: "online",
				state: "active",
				kind: "web",
			},
		]);
	});

	test("distinguishes active in requested chat from online elsewhere", () => {
		const sessions = new Map([
			["user-1", [record({ sessionId: "s1", userId: "user-1", state: "active", contextChatId: "chat-1" })]],
			["user-2", [record({ sessionId: "s2", userId: "user-2", state: "active", contextChatId: "chat-2" })]],
		]);

		expect(
			projectPresenceSnapshots({
				userIds: ["user-1", "user-2"],
				sessionsByUser: sessions,
				chatId: "chat-1",
				available: true,
			}).map((snapshot) => ({ userId: snapshot.userId, chatStatus: snapshot.chatStatus })),
		).toEqual([
			{ userId: "user-1", chatStatus: "active_in_chat" },
			{ userId: "user-2", chatStatus: "online_elsewhere" },
		]);
	});
});

describe("presence store seam", () => {
	test("cleans up expired sessions and returns offline only when the service is available", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		await createPresenceSession({ userId: "user-1", kind: "web", state: "active", nowMs: 1_000 });
		const live = await queryPresenceSnapshots({ userIds: ["user-1"], nowMs: 30_000 });
		expect(live.snapshots[0]?.status).toBe("online");

		const expired = await queryPresenceSnapshots({ userIds: ["user-1"], nowMs: 70_000 });
		expect(expired.available).toBe(true);
		expect(expired.snapshots[0]).toMatchObject({ userId: "user-1", status: "offline" });
	});

	test("enforces the per-user session cap atomically through the adapter", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		for (let i = 0; i < 10; i++) {
			await upsertPresenceSession({
				sessionId: `session-${i}`,
				userId: "user-1",
				kind: "web",
				state: "active",
				nowMs: 1_000 + i,
			});
		}

		expect(adapter.sessions.get("user-1")?.size).toBe(8);
		expect(adapter.sessions.get("user-1")?.has("session-0")).toBe(false);
		expect(adapter.sessions.get("user-1")?.has("session-1")).toBe(false);
	});

	test("degrades snapshots to unknown when store reads fail", async () => {
		setPresenceAdapterForTest({
			async upsertSession() {},
			async deleteSession() {},
			async readUsersSessions() {
				throw new Error("redis down");
			},
		});

		const result = await queryPresenceSnapshots({ userIds: ["user-1", "user-2"], chatId: "chat-1" });
		expect(result.available).toBe(false);
		expect(result.snapshots).toEqual([
			{ userId: "user-1", status: "unknown", state: null, kind: null, chatStatus: "unknown" },
			{ userId: "user-2", status: "unknown", state: null, kind: null, chatStatus: "unknown" },
		]);
	});

	test("delete is idempotent", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		await createPresenceSession({ userId: "user-1", kind: "web", nowMs: 1_000 });
		await deletePresenceSession({ sessionId: "missing", userId: "user-1", nowMs: 2_000 });
		expect(adapter.sessions.get("user-1")?.size).toBe(1);
	});

	test("keeps legacy chat presence scoped per chat for a reused clientId", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		await upsertChatPresence({
			chatId: "chat-a",
			userId: "user-1",
			clientId: "client-1",
			kind: "web",
			state: "active",
		});
		await upsertChatPresence({
			chatId: "chat-b",
			userId: "user-1",
			clientId: "client-1",
			kind: "web",
			state: "active",
		});
		expect(adapter.sessions.get("user-1")?.size).toBe(2);

		await clearChatPresence({ chatId: "chat-a", clientId: "client-1", userId: "user-1" });

		const remaining = [...(adapter.sessions.get("user-1")?.values() ?? [])];
		expect(remaining).toHaveLength(1);
		expect(remaining[0]?.contextChatId).toBe("chat-b");
	});

	test("uses one bounded adapter batch for multi-user queries", async () => {
		const adapter = new MemoryPresenceAdapter();
		const readUsersSessions = vi.spyOn(adapter, "readUsersSessions");
		setPresenceAdapterForTest(adapter);

		await queryPresenceSnapshots({ userIds: ["user-1", "user-2", "user-1"] });

		expect(readUsersSessions).toHaveBeenCalledTimes(1);
		expect(readUsersSessions).toHaveBeenCalledWith(
			{ userIds: ["user-1", "user-2"], nowMs: expect.any(Number) },
			expect.any(Object),
		);
	});
});

describe("presence lease tokens", () => {
	test("rejects tampering, wrong session ids, and expiry", () => {
		process.env.PRESENCE_TOKEN_SECRET = "test-secret";
		const token = signPresenceLeaseToken({
			sessionId: "session-1",
			userId: "user-1",
			kind: "agent",
			contextChatId: "chat-1",
			nowMs: 1_000,
			ttlSeconds: 60,
		});

		expect(verifyPresenceLeaseToken(token, { sessionId: "session-1", nowMs: 30_000 })).toMatchObject({
			sessionId: "session-1",
			userId: "user-1",
			kind: "agent",
			contextChatId: "chat-1",
		});
		expect(verifyPresenceLeaseToken(token, { sessionId: "session-2", nowMs: 30_000 })).toBeNull();
		expect(verifyPresenceLeaseToken(`${token.slice(0, -2)}xx`, { sessionId: "session-1", nowMs: 30_000 })).toBeNull();
		expect(verifyPresenceLeaseToken(token, { sessionId: "session-1", nowMs: 70_000 })).toBeNull();
	});

	test("rotates short-lived tokens before expiry", () => {
		process.env.PRESENCE_TOKEN_SECRET = "test-secret";
		const token = signPresenceLeaseToken({
			sessionId: "session-1",
			userId: "user-1",
			kind: "web",
			nowMs: 1_000,
			ttlSeconds: 100,
		});
		const payload = verifyPresenceLeaseToken(token, { sessionId: "session-1", nowMs: 2_000 });
		expect(payload).not.toBeNull();
		if (!payload) throw new Error("Expected valid lease token payload");
		expect(shouldRotatePresenceLeaseToken(payload, 20_000)).toBe(true);
	});
});

function record(input: Partial<PresenceSessionRecord> & { sessionId: string; userId: string }): PresenceSessionRecord {
	return {
		sessionId: input.sessionId,
		userId: input.userId,
		kind: input.kind ?? "web",
		state: input.state ?? "active",
		contextChatId: input.contextChatId ?? null,
		createdAtMs: input.createdAtMs ?? 0,
		updatedAtMs: input.updatedAtMs ?? 0,
		expiresAtMs: input.expiresAtMs ?? 60_000,
	};
}
