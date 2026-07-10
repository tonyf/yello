import { describe, expect, test } from "bun:test";
import { ApiError } from "@yellobook/core";
import { startChatFollowPresence, startCliPresence, startGatewayPresence } from "./presence";

describe("startCliPresence", () => {
	test("publishes only for long-lived chat follow and starts gateway idle", async () => {
		const creates: unknown[] = [];
		const api = {
			async createPresenceSession(body: unknown) {
				creates.push(body);
				return {
					sessionId: `session-${creates.length}`,
					token: `token-${creates.length}`,
					expiresAt: "later",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession() {
				return { token: null, expiresAt: "later" };
			},
			async deletePresenceSession() {},
		};

		expect(startChatFollowPresence(api, "chat-1", false)).toBeNull();
		const followPresence = startChatFollowPresence(api, "chat-1", true);
		const gatewayPresence = startGatewayPresence(api);
		await followPresence?.beat();
		await gatewayPresence.beat();
		await followPresence?.stop();
		await gatewayPresence.stop();

		expect(creates).toEqual([
			{ state: "active", context: { chatId: "chat-1" } },
			{ state: "idle", context: null },
		]);
	});

	test("creates, renews, rotates, tracks activity, and deletes a lease", async () => {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		const api = {
			async createPresenceSession(...args: unknown[]) {
				calls.push({ method: "create", args });
				return {
					sessionId: "session-1",
					token: "token-1",
					expiresAt: "later",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession(...args: unknown[]) {
				calls.push({ method: "renew", args });
				return { token: "token-2", expiresAt: "later" };
			},
			async deletePresenceSession(...args: unknown[]) {
				calls.push({ method: "delete", args });
			},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		const endActivity = presence.beginActivity("chat-1");
		await presence.beat();
		endActivity();
		await presence.beat();
		await presence.stop();

		expect(calls).toEqual([
			{ method: "create", args: [{ state: "idle", context: null }] },
			{
				method: "renew",
				args: ["session-1", "token-1", { state: "active", context: { chatId: "chat-1" } }],
			},
			{ method: "renew", args: ["session-1", "token-2", { state: "idle", context: null }] },
			{ method: "delete", args: ["session-1", "token-2"] },
		]);
	});

	test("recreates after an expired scoped token", async () => {
		let creates = 0;
		let renews = 0;
		const api = {
			async createPresenceSession() {
				creates++;
				return {
					sessionId: `session-${creates}`,
					token: `token-${creates}`,
					expiresAt: "later",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession() {
				renews++;
				throw new ApiError("expired", 401);
			},
			async deletePresenceSession() {},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		await presence.beat();
		await presence.stop();

		expect(creates).toBe(2);
		expect(renews).toBe(1);
	});

	test("recreates with normal auth when a chat context change is rejected", async () => {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		let creates = 0;
		const api = {
			async createPresenceSession(...args: unknown[]) {
				creates++;
				calls.push({ method: "create", args });
				return {
					sessionId: `session-${creates}`,
					token: `token-${creates}`,
					expiresAt: "later",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession(...args: unknown[]) {
				calls.push({ method: "renew", args });
				throw new ApiError("context change requires a new lease", 403);
			},
			async deletePresenceSession(...args: unknown[]) {
				calls.push({ method: "delete", args });
			},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		presence.beginActivity("chat-1");
		await presence.beat();
		await presence.stop();

		expect(calls).toContainEqual({ method: "delete", args: ["session-1", "token-1"] });
		expect(calls.filter((call) => call.method === "create")).toHaveLength(2);
		expect(calls.at(-1)).toEqual({ method: "delete", args: ["session-2", "token-2"] });
	});

	test("keeps the newest concurrent gateway activity visible and falls back safely", async () => {
		const updates: Array<{ state?: string; context?: { chatId?: string | null } | null }> = [];
		const api = {
			async createPresenceSession(body: (typeof updates)[number]) {
				updates.push(body);
				return {
					sessionId: "session-1",
					token: "token-1",
					expiresAt: "later",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession(_sessionId: string, _token: string, body: (typeof updates)[number]) {
				updates.push(body);
				return { token: null, expiresAt: "later" };
			},
			async deletePresenceSession() {},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		const endFirst = presence.beginActivity("chat-1");
		await presence.beat();
		const endSecond = presence.beginActivity("chat-2");
		await presence.beat();
		endSecond();
		await presence.beat();
		endFirst();
		await presence.beat();
		await presence.stop();

		expect(updates).toEqual([
			{ state: "idle", context: null },
			{ state: "active", context: { chatId: "chat-1" } },
			{ state: "active", context: { chatId: "chat-2" } },
			{ state: "active", context: { chatId: "chat-1" } },
			{ state: "idle", context: null },
		]);
	});

	test("does not spin on persistent auth failures when creating a lease", async () => {
		let creates = 0;
		const api = {
			async createPresenceSession(): Promise<never> {
				creates++;
				throw new ApiError("missing presence:write", 403);
			},
			async renewPresenceSession() {
				return { token: null, expiresAt: "later" };
			},
			async deletePresenceSession() {},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		// Each explicit publish may try the create once; a rejected create must not requeue itself.
		expect(creates).toBe(1);
		await presence.beat();
		expect(creates).toBe(2);
		await presence.stop();
		expect(creates).toBe(2);
	});

	test("keeps callers usable when presence is unavailable", async () => {
		const api = {
			async createPresenceSession() {
				throw new Error("unavailable");
			},
			async renewPresenceSession() {
				throw new Error("unavailable");
			},
			async deletePresenceSession() {},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000 });
		await expect(presence.beat()).resolves.toBeUndefined();
		await presence.stop();
	});
});
