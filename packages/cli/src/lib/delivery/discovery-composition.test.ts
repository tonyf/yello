import { afterEach, expect, test } from "bun:test";
import { publishDiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { discoveryEvents as serverDiscoveryEvents } from "@server/features/chat-discovery/stream";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { CliError } from "@/lib/json-output";
import { ChatDiscovery } from "./discovery";
import { discoveryEvents } from "./discovery-events";
import { installInbox } from "./fixtures/inbox-fixture";
import { sessionFixture } from "./fixtures/session-fixture";
import { clockDelay } from "./lifecycle-types";

const fixtures: ReturnType<typeof composition>[] = [];

const gates: ReturnType<typeof Promise.withResolvers<void>>[] = [];

function composition() {
	const f = sessionFixture({ discovery: (options) => new ChatDiscovery(options) });
	let traversals = 0;
	f.api.discoveryPage = async () => {
		traversals++;

		return { data: f.chats.filter((chat) => f.inspections.has(chat.id)), cursor: null };
	};

	const app = new Hono().get("/events", (c) =>
		streamSSE(c, async (stream) => {
			const connection = new AbortController();
			const signal = AbortSignal.any([c.req.raw.signal, connection.signal]);
			stream.onAbort(() => connection.abort());

			try {
				for await (const event of serverDiscoveryEvents(
					f.profileId,
					async (ids) => new Set(ids.filter((id) => f.inspections.has(id))),
					signal,
				))
					await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
			} finally {
				connection.abort();
			}
		}),
	);

	f.api.discoveryEvents = async function* (signal) {
		yield* discoveryEvents(await app.request("/events", { signal }), signal);
	};

	return { ...f, traversals: () => traversals };
}

function fixture() {
	const f = composition();
	fixtures.push(f);

	return f;
}

afterEach(async () => {
	for (const gate of gates.splice(0)) gate.resolve();

	for (const f of fixtures.splice(0)) {
		await f.manager.close();
		expect(f.clock.pending).toBe(0);
		expect(f.stats().activeReads).toBe(0);
	}
});

test.each(["snapshot", "feed"])("discovery %s credential loss stops the session and both loops", async (route) => {
	const f = fixture();
	const chat = f.add("held receipt");
	f.add();
	const failure = new CliError("Session credentials expired", "http_401", 401);
	let revoked = false;
	let pages = 0;
	let feeds = 0;
	const page = f.api.discoveryPage;
	f.api.discoveryPage = async (cursor) => {
		pages++;

		if (revoked && route === "snapshot") throw failure;

		return page(cursor);
	};

	f.api.discoveryEvents = async function* (signal) {
		feeds++;

		if (revoked && route === "feed") throw failure;
		yield { type: "ready" };
		await clockDelay(f.clock, 2000, signal);
	};

	await f.start();
	expect(f.manager.status()).toMatchObject({ total: 2, readConnections: 1 });
	expect(f.submissions).toHaveLength(1);
	revoked = true;
	f.select({ mode: "all" });
	await f.clock.advance(2500);
	expect(f.fatal).toEqual([failure]);
	expect(() => f.manager.status()).toThrow();
	expect(f.stats().activeReads).toBe(0);
	const requests = { pages, feeds };
	await f.clock.advance(10000);
	expect({ pages, feeds }).toEqual(requests);
	expect(f.claims).toHaveLength(2);
	expect(f.submissions).toHaveLength(1);
	expect(f.writes).toHaveLength(0);
	expect(f.fatal).toEqual([failure]);
	expect(f.clock.pending).toBe(0);
	await expect(f.manager.send(chat.id, "stopped", crypto.randomUUID())).rejects.toThrow();
});

test.each(["snapshot", "feed"])("discovery %s capability loss leaves inbox delivery active", async (route) => {
	const f = fixture();
	const pushEvent = installInbox(f.api, f.profileId, f.clock);
	f.add("held receipt");
	f.add();
	let revoked = false;
	const page = f.api.discoveryPage;

	f.api.discoveryPage = async (cursor) => {
		if (revoked && route === "snapshot") throw new CliError("Requires chats:list", "http_403", 403);

		return page(cursor);
	};

	f.api.discoveryEvents = async function* (signal) {
		if (revoked && route === "feed") throw new CliError("Requires chats:list", "http_403", 403);
		yield { type: "ready" };
		await clockDelay(f.clock, 2000, signal);
	};

	await f.start();
	revoked = true;
	f.select({ mode: "all" });
	await f.clock.advance(2500);
	expect(f.fatal).toEqual([]);
	expect(f.manager.status().discovery.state).toBe("degraded");
	expect(f.manager.receivesEvents()).toBe(true);
	pushEvent();
	f.manager.nativeChanged();
	await f.clock.advance(5000);
	expect(f.submissions.some((entry) => entry.kind === "event")).toBe(true);
	expect(f.fatal).toEqual([]);
});

test.each(["unavailable", "request_timeout"])(
	"A07 real discovery retries initial %s with a connected silent SSE feed",
	async (code) => {
		const f = fixture();
		const chat = f.add();
		f.failures.set(chat.id, new CliError("Try later", code, 503));
		await f.start();
		expect(f.manager.status().discovery.state).toBe("ready");
		expect(f.traversals()).toBe(1);
		const deadline = f.manager.status(chat.id).chats[0]!.retryAt!;
		expect(deadline).toBe(5000);
		f.failures.delete(chat.id);
		await f.clock.advance(deadline - f.clock.now() - 1);
		expect(f.inspectionsRead).toEqual([chat.id]);
		await f.clock.advance(1);
		expect(f.inspectionsRead).toEqual([chat.id, chat.id]);
		expect(f.claims).toEqual([chat.id]);
		expect(f.traversals()).toBe(1);
	},
);

test("membership SSE traverses and retires an ACK-blocked child while background inspection is blocked", async () => {
	const f = fixture();
	const chat = f.add("held receipt");
	await f.start();
	expect(f.manager.status(chat.id).chats[0]?.state).toBe("waiting_for_ack");
	expect(f.manager.status().readConnections).toBe(0);
	const background = [f.add(), f.add()];
	const gate = Promise.withResolvers<void>();
	gates.push(gate);
	const inspect = f.api.inspectDelivery;
	f.api.inspectDelivery = async (id) => {
		if (background.some((entry) => entry.id === id)) await gate.promise;

		return inspect(id);
	};

	publishDiscoveryInvalidation({ profileId: f.profileId });
	await Bun.sleep(150);
	await f.clock.advance(100);
	expect(f.manager.status().diagnostics.lanes.background.active).toBe(2);
	const before = f.traversals();
	f.inspections.delete(chat.id);
	publishDiscoveryInvalidation({ profileId: f.profileId });
	await Bun.sleep(150);
	await f.clock.advance(100);
	expect(f.traversals()).toBe(before + 1);
	expect(f.manager.status(chat.id).chats).toEqual([]);
	expect(f.manager.status().diagnostics.lanes.background.active).toBe(2);
	expect(f.manager.status().bufferedBytes).toBe(0);
	expect(f.inspectionsRead).toEqual([chat.id, chat.id]);
});

test("A15 losing the membership event preserves the receipt until periodic authoritative reconciliation", async () => {
	const f = fixture();
	const chat = f.add("retained until evidence");
	await f.start();
	const batch = f.batch(chat.id);
	f.inspections.delete(chat.id);
	await f.clock.advance(10000);
	expect(f.manager.read(chat.id, batch.id, batch.receipt)).toBeDefined();
	expect(f.traversals()).toBe(1);
	await f.clock.advance(24000);
	expect(f.traversals()).toBeGreaterThanOrEqual(2);
	expect(f.manager.status(chat.id).chats).toEqual([]);
	expect(f.claims).toEqual([chat.id]);
});
