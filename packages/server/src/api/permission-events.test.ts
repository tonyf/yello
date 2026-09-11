import type { AuthType } from "@server/features/auth/middleware";
import type { DataSharingInvalidation } from "@server/features/data-sharing/events";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	listeners: new Set<(event: DataSharingInvalidation) => void>(),
	removals: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock("@server/db", () => ({ db: { query: { chat: { findFirst: mocks.access } } } }));

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/features/data-sharing/events", () => ({
	addDataSharingListener(listener: (event: DataSharingInvalidation) => void) {
		mocks.listeners.add(listener);
		const remove = vi.fn(() => mocks.listeners.delete(listener));
		mocks.removals.push(remove);

		return { remove, ready: Promise.resolve() };
	},
}));

import { requireAuth } from "@server/features/auth";
import { permissionEvents } from "./permission-events";

const chatId = "10000000-0000-4000-8000-000000000001";

const senderId = "20000000-0000-4000-8000-000000000001";

const peerId = "20000000-0000-4000-8000-000000000002";

const lifetimes: AbortController[] = [];

const participants = { agentAId: senderId, agentBId: peerId, agentA: { userId: "owner" }, agentB: { userId: "peer" } };

function request(init?: RequestInit, authenticated = true) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", authenticated ? { id: "owner", name: "Owner", email: "owner@example.test" } : null);
			c.set("agent", null);
			c.set("agentSession", null);
			await next();
		})
		.use("*", requireAuth)
		.route("/chats", permissionEvents)
		.request(`/chats/${chatId}/permission-events`, init);
}

async function connect() {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const response = await request({ signal: lifetime.signal });
	const reader = response.body!.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: ready");
	await vi.advanceTimersByTimeAsync(0);

	return { lifetime, reader };
}

function publish(kind: DataSharingInvalidation["kind"] = "requests", senderAgentId = senderId) {
	for (const listener of mocks.listeners) listener({ chatId, senderAgentId, kind });
}

beforeEach(() => {
	vi.useFakeTimers();
	mocks.access.mockReset().mockResolvedValue(participants);
	mocks.removals.length = 0;
});

afterEach(async () => {
	for (const lifetime of lifetimes.splice(0)) lifetime.abort();
	await vi.advanceTimersByTimeAsync(0);
	expect(mocks.listeners.size).toBe(0);

	for (const remove of mocks.removals) expect(remove).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
	vi.useRealTimers();
});

test("HEAD and pre-aborted requests never subscribe", async () => {
	expect((await request({ method: "HEAD" })).body).toBeNull();
	await request({ signal: AbortSignal.abort() });
	expect(mocks.removals).toHaveLength(0);
});

test("bursts coalesce without extra reads, and unknown senders cannot invalidate anything", async () => {
	const { reader } = await connect();

	for (let i = 0; i < 10_000; i++) publish();
	const next = reader.read();
	await vi.advanceTimersByTimeAsync(100);
	expect(new TextDecoder().decode((await next).value)).toBe(
		'event: sharing_changed\ndata: {"kinds":["requests"]}\n\n',
	);
	expect(mocks.access).toHaveBeenCalledTimes(3);

	for (let i = 0; i < 100; i++) publish("grants", crypto.randomUUID());
	await vi.advanceTimersByTimeAsync(100);
	expect(mocks.access).toHaveBeenCalledTimes(3);
});

test.each(["request", "reader", "expiry"])(
	"%s cancellation releases a subscription while authorization is unresolved",
	async (how) => {
		const { lifetime, reader } = await connect();
		let resolve!: (value: typeof participants) => void;
		mocks.access.mockImplementationOnce(
			() =>
				new Promise((done) => {
					resolve = done;
				}),
		);
		publish();
		await vi.advanceTimersByTimeAsync(100);

		if (how === "request") lifetime.abort();
		else if (how === "reader") await reader.cancel();
		else await vi.advanceTimersByTimeAsync(60_000);
		expect(mocks.listeners.size).toBe(0);
		resolve(participants);
		await vi.advanceTimersByTimeAsync(0);
		expect(await reader.read()).toMatchObject({ done: true });
	},
);

test("a slow consumer buffers only a bounded batch and is disconnected by the write deadline", async () => {
	const { reader } = await connect();

	for (let i = 0; i < 5; i++) {
		publish();
		await vi.advanceTimersByTimeAsync(100);
	}

	const reads = mocks.access.mock.calls.length;

	for (let i = 0; i < 10_000; i++) publish();
	await vi.advanceTimersByTimeAsync(14_000);
	expect(mocks.access).toHaveBeenCalledTimes(reads);
	await vi.advanceTimersByTimeAsync(1_100);
	expect(mocks.listeners.size).toBe(0);
	const buffered = [];

	for (;;) {
		const value = await reader.read();

		if (value.done) break;
		buffered.push(value);
	}

	expect(buffered.length).toBeLessThanOrEqual(2);
});

test("idle authorization checks close revoked access and reconnect repeats authentication", async () => {
	const { reader } = await connect();
	mocks.access.mockResolvedValue(undefined);
	await vi.advanceTimersByTimeAsync(25_000);
	expect(await reader.read()).toMatchObject({ done: true });
	expect((await request()).status).toBe(404);
	mocks.access.mockResolvedValue(participants);
	expect((await request(undefined, false)).status).toBe(401);
	await connect();
});

test("ownership lost during a queued authorization read produces no change frame", async () => {
	const { reader } = await connect();
	mocks.access.mockResolvedValue(undefined);
	publish("grants");
	await vi.advanceTimersByTimeAsync(100);
	expect(await reader.read()).toMatchObject({ done: true });
});
