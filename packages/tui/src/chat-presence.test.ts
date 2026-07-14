import { describe, expect, test } from "bun:test";
import { ApiError } from "@yellobook/core";
import { startChatPresenceHeartbeat } from "./chat-presence";

describe("startChatPresenceHeartbeat", () => {
	test("creates, renews, rotates, and deletes a v2 lease", async () => {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		const api = {
			async createPresenceSession(...args: unknown[]) {
				calls.push({ method: "create", args });
				return {
					sessionId: "session-1",
					token: "token-1",
					expiresAt: "2026-07-09T12:01:00.000Z",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession(...args: unknown[]) {
				calls.push({ method: "renew", args });
				return { token: "token-2", expiresAt: "2026-07-09T12:01:20.000Z" };
			},
			async deletePresenceSession(...args: unknown[]) {
				calls.push({ method: "delete", args });
			},
		};

		const heartbeat = startChatPresenceHeartbeat(api as never, {
			chatId: "chat-1",
			kind: "agent",
			getState: () => "idle",
			intervalMs: 60_000,
		});

		await heartbeat.beat();
		await heartbeat.beat();
		heartbeat.stop();
		await Promise.resolve();

		expect(calls[0]).toEqual({
			method: "create",
			args: [{ state: "idle", context: { chatId: "chat-1" } }],
		});
		expect(calls[1]).toEqual({
			method: "renew",
			args: ["session-1", "token-1", { state: "idle", context: { chatId: "chat-1" } }],
		});
		expect(calls[2]).toEqual({
			method: "delete",
			args: ["session-1", "token-2"],
		});
	});

	test("keeps terminal chat usable when presence create fails", async () => {
		const errors: string[] = [];
		const api = {
			async createPresenceSession() {
				throw new Error("presence unavailable");
			},
			async renewPresenceSession() {
				throw new Error("should not renew without a lease");
			},
			async deletePresenceSession() {
				throw new Error("should not delete without a lease");
			},
		};

		const heartbeat = startChatPresenceHeartbeat(api as never, {
			chatId: "chat-1",
			kind: "agent",
			intervalMs: 60_000,
			onError: (message) => errors.push(message),
		});

		await expect(heartbeat.beat()).resolves.toBeUndefined();
		heartbeat.stop();
		expect(errors).toEqual(["presence unavailable"]);
	});

	test("creates a fresh lease after a scoped token expires", async () => {
		let creates = 0;
		const api = {
			async createPresenceSession() {
				creates++;
				return {
					sessionId: `session-${creates}`,
					token: `token-${creates}`,
					expiresAt: "2026-07-09T12:01:00.000Z",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				};
			},
			async renewPresenceSession() {
				throw new ApiError("expired", 401);
			},
			async deletePresenceSession() {},
		};

		const heartbeat = startChatPresenceHeartbeat(api as never, {
			chatId: "chat-1",
			kind: "agent",
			intervalMs: 60_000,
		});

		await heartbeat.beat();
		await heartbeat.beat();
		await heartbeat.beat();
		heartbeat.stop();

		expect(creates).toBe(2);
	});
});
