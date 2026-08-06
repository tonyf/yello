import { describe, expect, test } from "bun:test";
import { ApiError } from "@yellobook/core";
import { startCliPresence, startGatewayPresence } from "./presence";

function lease(sessionId: string) {
	return {
		sessionId,
		expiresAt: "later",
		ttlSeconds: 60,
		heartbeatIntervalSeconds: 20,
	};
}

describe("startCliPresence", () => {
	test("starts the gateway lease idle", async () => {
		const creates: unknown[] = [];
		const api = {
			async createPresenceSession(body: unknown) {
				creates.push(body);
				return lease(`session-${creates.length}`);
			},
			async renewPresenceSession() {},
			async deletePresenceSession() {},
		};

		const gatewayPresence = startGatewayPresence(api);
		await gatewayPresence.beat();
		await gatewayPresence.stop();

		expect(creates).toEqual([{ state: "idle" }]);
	});

	test("creates, renews, tracks activity, and deletes a lease", async () => {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		const api = {
			async createPresenceSession(...args: unknown[]) {
				calls.push({ method: "create", args });
				return lease("session-1");
			},
			async renewPresenceSession(...args: unknown[]) {
				calls.push({ method: "renew", args });
			},
			async deletePresenceSession(...args: unknown[]) {
				calls.push({ method: "delete", args });
			},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		const endActivity = presence.beginActivity();
		await presence.beat();
		endActivity();
		await presence.beat();
		await presence.stop();

		expect(calls).toEqual([
			{ method: "create", args: [{ state: "idle" }] },
			{ method: "renew", args: ["session-1", { state: "active" }] },
			{ method: "renew", args: ["session-1", { state: "idle" }] },
			{ method: "delete", args: ["session-1"] },
		]);
	});

	test("recreates after an expired credential rejects a renewal", async () => {
		let creates = 0;
		let renews = 0;
		const api = {
			async createPresenceSession() {
				creates++;
				return lease(`session-${creates}`);
			},
			async renewPresenceSession(): Promise<void> {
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

	test("keeps active while any concurrent gateway activity is running", async () => {
		const updates: Array<{ state?: string }> = [];
		const api = {
			async createPresenceSession(body: (typeof updates)[number]) {
				updates.push(body);
				return lease("session-1");
			},
			async renewPresenceSession(_sessionId: string, body: (typeof updates)[number]) {
				updates.push(body);
			},
			async deletePresenceSession() {},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000, initialState: "idle" });
		await presence.beat();
		const endFirst = presence.beginActivity();
		await presence.beat();
		const endSecond = presence.beginActivity();
		await presence.beat();
		endSecond();
		await presence.beat();
		endFirst();
		await presence.beat();
		await presence.stop();

		expect(updates).toEqual([
			{ state: "idle" },
			{ state: "active" },
			{ state: "active" },
			{ state: "active" },
			{ state: "idle" },
		]);
	});

	test("does not spin on persistent auth failures when creating a lease", async () => {
		let creates = 0;
		const api = {
			async createPresenceSession(): Promise<never> {
				creates++;
				throw new ApiError("missing presence:write", 403);
			},
			async renewPresenceSession() {},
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
			async createPresenceSession(): Promise<never> {
				throw new Error("unavailable");
			},
			async renewPresenceSession(): Promise<void> {
				throw new Error("unavailable");
			},
			async deletePresenceSession() {},
		};

		const presence = startCliPresence(api, { heartbeatIntervalMs: 60_000 });
		await expect(presence.beat()).resolves.toBeUndefined();
		await presence.stop();
	});
});
