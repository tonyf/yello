import type { AuthType } from "@server/features/auth/middleware";
import type { PresenceSnapshotResponse } from "@server/features/presence/presence";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	access: vi.fn<() => Promise<boolean>>(),
	snapshots: vi.fn<(input: { agentIds: string[] }) => Promise<PresenceSnapshotResponse>>(),
	listeners: new Set<(agentId: string) => void>(),
	removals: [] as ReturnType<typeof vi.fn>[],
	warn: vi.fn(),
	profile: vi.fn(),
}));

vi.mock("@server/db", () => ({ db: { query: { agentProfile: { findFirst: mocks.profile } } } }));

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: mocks.warn }, serializeError: () => ({}) }));

vi.mock("@server/infra/rate-limit", () => ({
	rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/features/presence/access", () => ({ canReadPresence: mocks.access }));

vi.mock("@server/features/presence/presence", () => ({
	queryPresenceSnapshots: mocks.snapshots,
	createPresenceSession: vi.fn(),
	upsertPresenceSession: vi.fn(),
	deletePresenceSession: vi.fn(),
}));

vi.mock("@server/features/presence/fanout", () => ({
	addPresenceInvalidationListener(listener: (agentId: string) => void) {
		mocks.listeners.add(listener);
		const remove = vi.fn(() => mocks.listeners.delete(listener));
		mocks.removals.push(remove);

		return remove;
	},
}));

import { presenceEvents } from "@server/features/presence/stream";
import app from "./presence";

const ids = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];

const lifetimes: AbortController[] = [];

const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];

function snapshot(agentIds = ids, available = true): PresenceSnapshotResponse {
	return {
		available,
		asOf: new Date().toISOString(),
		snapshots: agentIds.map((agentId) => ({ agentId, status: available ? "online" : "unknown", state: null })),
	};
}

function publish(agentId = ids[0]) {
	for (const listener of mocks.listeners) listener(agentId);
}

function request(init?: RequestInit, capability = true, authenticated = true) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			// SAFETY: Only the authentication fields consumed by the real middleware are needed in this fixture.
			c.set(
				"agentSession",
				authenticated
					? ({
							userId: "owner",
							user: { id: "owner" },
							agent: {
								id: "runtime",
								capabilityGrants: capability ? [{ capability: "presence:read", status: "active" }] : [],
							},
						} as NonNullable<AuthType["agentSession"]>)
					: null,
			);
			c.set("user", null);
			await next();
		})
		.route("/presence", app)
		.request(`/presence/events?agentIds=${ids.join(",")}`, init);
}

async function connect() {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const response = await request({ signal: lifetime.signal });
	const reader = response.body!.getReader();
	readers.push(reader);

	return { lifetime, response, reader };
}

async function read(reader: ReadableStreamDefaultReader<Uint8Array>) {
	return new TextDecoder().decode((await reader.read()).value);
}

beforeEach(() => {
	vi.useFakeTimers();
	mocks.access.mockReset().mockResolvedValue(true);
	mocks.snapshots.mockReset().mockImplementation(async ({ agentIds }) => snapshot(agentIds));
	mocks.profile.mockReset().mockResolvedValue({ id: ids[0], userId: "owner" });
	mocks.warn.mockClear();
	mocks.removals.length = 0;
});

afterEach(async () => {
	for (const lifetime of lifetimes.splice(0)) lifetime.abort();

	for (const reader of readers.splice(0)) await reader.cancel();
	await vi.advanceTimersByTimeAsync(0);
	expect(mocks.listeners.size).toBe(0);
	expect(vi.getTimerCount()).toBe(0);
	vi.useRealTimers();
});

test("HEAD and already aborted requests start no subscription, snapshot, or timers", async () => {
	const head = await request({ method: "HEAD" });
	expect(head.status).toBe(200);
	expect(head.body).toBeNull();
	expect(head.headers.get("content-type")).toContain("text/event-stream");
	expect(head.headers.get("cache-control")).toBe("no-cache, no-transform");
	const aborted = await request({ signal: AbortSignal.abort() });
	expect(await aborted.text()).toBe("");
	expect(mocks.access).toHaveBeenCalledTimes(2);
	expect(mocks.snapshots).not.toHaveBeenCalled();
	expect(mocks.removals).toHaveLength(0);
});

test("normal updates coalesce watched IDs and recheck visibility after the read", async () => {
	const { reader } = await connect();
	expect(await read(reader)).toContain("event: presence-initial");
	mocks.snapshots.mockClear();
	mocks.access.mockClear();

	for (let i = 0; i < 10_000; i++) publish(ids[i % ids.length]);
	publish(crypto.randomUUID());
	const next = read(reader);
	await vi.advanceTimersByTimeAsync(100);
	expect(await next).toContain("event: presence\n");
	expect(mocks.snapshots).toHaveBeenCalledExactlyOnceWith({ agentIds: ids });
	expect(mocks.access).toHaveBeenCalledExactlyOnceWith("owner", ids[0], ids, null);
	expect(mocks.snapshots.mock.invocationCallOrder[0]).toBeLessThan(mocks.access.mock.invocationCallOrder[0]);
});

test("a blocked consumer performs no further snapshot work and closes its stalled write", async () => {
	const { reader } = await connect();
	await read(reader);
	// Fill Hono's bounded readable queue, then leave the next write pending.
	publish();
	await vi.advanceTimersByTimeAsync(100);
	publish();
	await vi.advanceTimersByTimeAsync(100);
	const calls = mocks.snapshots.mock.calls.length;

	for (let i = 0; i < 10_000; i++) publish(ids[i % ids.length]);
	await vi.advanceTimersByTimeAsync(14_999);
	expect(mocks.snapshots).toHaveBeenCalledTimes(calls);
	expect(mocks.listeners.size).toBe(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(mocks.listeners.size).toBe(0);
	expect(mocks.removals[0]).toHaveBeenCalledOnce();
	let buffered = 0;

	while (!(await reader.read()).done) buffered++;
	expect(buffered).toBeLessThanOrEqual(2);
});

for (const ending of ["request abort", "reader cancel", "expiry"] as const) {
	test.each(["idle", "batch timer", "snapshot", "authorization"] as const)(
		`${ending} releases the %s wait exactly once`,
		async (boundary) => {
			const { lifetime, reader } = await connect();
			await read(reader);
			const gate = Promise.withResolvers<PresenceSnapshotResponse>();
			const access = Promise.withResolvers<boolean>();

			if (boundary === "snapshot") mocks.snapshots.mockImplementation(() => gate.promise);

			if (boundary === "authorization") mocks.access.mockImplementation(() => access.promise);

			if (boundary !== "idle") publish();

			if (boundary === "snapshot" || boundary === "authorization") await vi.advanceTimersByTimeAsync(100);

			// Drain healthy writes during expiry so the 15-second stall bound does not win first.
			const draining = (async () => {
				while (!(await reader.read()).done) {}
			})();

			if (ending === "request abort") lifetime.abort();
			else if (ending === "reader cancel") await reader.cancel();
			else await vi.advanceTimersByTimeAsync(90_000);
			await draining;
			await vi.advanceTimersByTimeAsync(0);
			expect(mocks.removals[0]).toHaveBeenCalledOnce();
			expect(vi.getTimerCount()).toBe(0);
			const calls = mocks.snapshots.mock.calls.length;
			gate.reject(new Error("late store failure"));
			access.reject(new Error("late access failure"));
			// A gate unused by this boundary has no awaiting producer.
			void gate.promise.catch(() => {});
			void access.promise.catch(() => {});
			publish();
			await vi.advanceTimersByTimeAsync(1000);
			expect(mocks.snapshots).toHaveBeenCalledTimes(calls);
			expect(mocks.warn).not.toHaveBeenCalled();
		},
	);
}

test("missed invalidations and passive lease expiry reconcile while heartbeats continue", async () => {
	const { reader } = await connect();
	await read(reader);
	mocks.snapshots.mockImplementation(async ({ agentIds }) => ({
		...snapshot(agentIds),
		snapshots: agentIds.map((agentId) => ({ agentId, status: "offline", state: null })),
	}));
	const events: string[] = [];

	const draining = (async () => {
		for (;;) {
			const next = await reader.read();

			if (next.done) return;
			events.push(new TextDecoder().decode(next.value));
		}
	})();

	await vi.advanceTimersByTimeAsync(60_000);
	expect(events.filter((event) => event.includes(": keepalive"))).toHaveLength(2);
	expect(events.find((event) => event.includes("presence-reconcile"))).toContain('"status":"offline"');
	expect(mocks.snapshots).toHaveBeenCalledTimes(2);
	await reader.cancel();
	await draining;
});

test("revoked visibility during a snapshot read emits no data and denies reconnection", async () => {
	const { reader } = await connect();
	await read(reader);
	const gate = Promise.withResolvers<PresenceSnapshotResponse>();
	mocks.snapshots.mockImplementation(() => gate.promise);
	publish();
	await vi.advanceTimersByTimeAsync(100);
	mocks.access.mockResolvedValue(false);
	gate.resolve(snapshot());
	expect((await reader.read()).done).toBe(true);
	expect((await request()).status).toBe(403);
	expect(mocks.removals).toHaveLength(1);
});

test.each(["capability", "authentication"] as const)(
	"expiry forces fresh %s checks on reconnect",
	async (revocation) => {
		const { reader } = await connect();
		await read(reader);

		const draining = (async () => {
			while (!(await reader.read()).done) {}
		})();

		await vi.advanceTimersByTimeAsync(90_000);
		await draining;
		const denied = await request(undefined, revocation !== "capability", revocation !== "authentication");
		expect(denied.status).toBe(revocation === "capability" ? 403 : 401);
		expect(mocks.removals).toHaveLength(1);
		const reconnected = await connect();
		expect(await read(reconnected.reader)).toContain("event: presence-initial");
	},
);

test.each(["snapshot", "authorization"] as const)(
	"%s failure closes the subscription and logs without exposing details",
	async (boundary) => {
		const { reader } = await connect();
		await read(reader);
		(boundary === "snapshot" ? mocks.snapshots : mocks.access).mockRejectedValue(new Error("private backend detail"));
		publish();
		const next = reader.read();
		await vi.advanceTimersByTimeAsync(100);
		expect((await next).done).toBe(true);
		expect(mocks.warn).toHaveBeenCalledOnce();
	},
);

test("a slow source coalesces bursts and repairs all agents after store recovery", async () => {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const source = presenceEvents({ agentIds: ids, signal: lifetime.signal, authorized: mocks.access });
	await source.next();
	mocks.snapshots.mockResolvedValueOnce(snapshot([ids[0]], false));
	publish();
	const degraded = source.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await degraded).value).toMatchObject({ event: "presence-degraded" });
	expect((await source.next()).value).toMatchObject({
		event: "presence",
		data: { available: false, snapshots: snapshot(ids, false).snapshots },
	});
	const calls = mocks.snapshots.mock.calls.length;

	for (let i = 0; i < 10_000; i++) publish();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(mocks.snapshots).toHaveBeenCalledTimes(calls);
	expect(vi.getTimerCount()).toBe(0);
	expect((await source.next()).value).toMatchObject({ event: "presence-recovered" });
	expect((await source.next()).value).toMatchObject({
		event: "presence",
		data: { available: true, snapshots: snapshot(ids).snapshots },
	});
	expect(mocks.snapshots.mock.calls.slice(-2)).toEqual([[{ agentIds: [ids[0]] }], [{ agentIds: ids }]]);
	await source.return();
});

test("invalidations during a held snapshot become one follow-up read", async () => {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const source = presenceEvents({ agentIds: ids, signal: lifetime.signal, authorized: mocks.access });
	await source.next();
	const gate = Promise.withResolvers<PresenceSnapshotResponse>();
	mocks.snapshots.mockImplementationOnce(() => gate.promise);
	publish();
	const first = source.next();
	await vi.advanceTimersByTimeAsync(100);

	for (let i = 0; i < 10_000; i++) publish(ids[i % ids.length]);
	await vi.advanceTimersByTimeAsync(10_000);
	expect(mocks.snapshots).toHaveBeenCalledTimes(2);
	expect(vi.getTimerCount()).toBe(0);
	gate.resolve(snapshot([ids[0]]));
	expect((await first).value).toMatchObject({ event: "presence" });
	expect((await source.next()).value).toMatchObject({
		event: "presence",
		data: { snapshots: snapshot(ids).snapshots },
	});
	expect(mocks.snapshots).toHaveBeenCalledTimes(3);
	expect(mocks.snapshots).toHaveBeenLastCalledWith({ agentIds: ids });
	await source.return();
});
