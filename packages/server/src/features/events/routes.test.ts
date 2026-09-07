import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();
	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/infra/s2", () => ({ createS2Basin: () => basin }));
vi.mock("@server/features/streams/backend", async (original) => {
	const actual = await original<typeof import("@server/features/streams/backend")>();
	return { ...actual, s2Backend: () => log };
});

import { MemoryStream } from "@server/features/streams/testing";

const basin = { streams: { create: async () => {}, reconfigure: async () => {} } };
let log = new MemoryStream();
const source = {
	kind: "chat" as const,
	id: "30000000-0000-4000-8000-000000000001",
	generation: "60000000-0000-4000-8000-000000000001",
};
const swarmSource = {
	kind: "swarm" as const,
	id: "40000000-0000-4000-8000-000000000001",
	generation: "60000000-0000-4000-8000-000000000002",
};

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { readAgentEvents } from "./store";

const userId = "10000000-0000-4000-8000-000000000001";
const agentA = "20000000-0000-4000-8000-000000000001";
const agentB = "20000000-0000-4000-8000-000000000002";
const agentC = "20000000-0000-4000-8000-000000000003";
const chatId = "30000000-0000-4000-8000-000000000001";
const swarmId = "40000000-0000-4000-8000-000000000001";
const caller = { userId, agentId: agentB, authHostId: "authenticated-host-one", chats: true, swarms: true };
const client = dbPool as unknown as PGlite;

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);
	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);
afterAll(() => client.close());
beforeEach(async () => {
	log = new MemoryStream();
	await db.delete(s.user);
	const now = new Date();
	await db
		.insert(s.user)
		.values({ id: userId, name: "Owner", email: "owner@events.test", createdAt: now, updatedAt: now });
	await db.insert(s.agentProfile).values(
		[agentA, agentB, agentC].map((id, i) => ({
			id,
			userId,
			name: `Agent ${i}`,
			username: `agent-${i}`,
			kind: "persistent" as const,
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.chat).values({ id: chatId, agentAId: agentA, agentBId: agentB });
	await db.insert(s.swarm).values({ id: swarmId, ownerUserId: userId, name: "Launch" });
	await db.insert(s.swarmMember).values({ swarmId, agentProfileId: agentB });
	await db.insert(s.conversationSource).values([
		{ id: source.generation, chatId, mode: "s2" },
		{ id: swarmSource.generation, swarmId, mode: "postgres" },
	]);
});

const append = async (eventId: string, _recipients?: string[]) =>
	log.append(
		JSON.stringify({
			chatId,
			fromAgentId: agentA,
			toAgentId: agentB,
			clientMessageId: eventId,
			content: "canonical",
			contentSha256: "test",
			signature: { kid: "test", alg: "ES256", value: "test", createdAt: new Date().toISOString() },
		}),
		await log.tail(),
	);

import type { EventRouteRegistration } from "@server/protocol/events";
// Exercise routing against the same migrated PostgreSQL engine as the event log.
import { assertEventRoute, disconnectEventRoute, listEventRoutes, registerEventRoute } from "./routes";

const hostOne = "50000000-0000-4000-8000-000000000001";
const hostTwo = "50000000-0000-4000-8000-000000000002";
function routeInput(overrides: Partial<EventRouteRegistration> = {}): EventRouteRegistration {
	return {
		id: crypto.randomUUID(),
		token: "a".repeat(64),
		hostId: hostOne,
		harness: "codex",
		sessionId: "session-one",
		contextHash: "b".repeat(64),
		chatId,
		version: 2,
		source: overrides.swarmId ? swarmSource : source,
		startNextSeqNum: "0",
		...overrides,
	};
}
describe("destinations across machines", () => {
	it("rejects a copied reservation on a different authenticated host", async () => {
		const input = routeInput();
		await registerEventRoute(caller, input);
		const rebound = { ...caller, authHostId: "authenticated-host-two" };
		await expect(registerEventRoute(rebound, input)).rejects.toMatchObject({ status: 409 });
		await expect(
			assertEventRoute(rebound, input.id, input.token, { chatId, generation: source.generation }),
		).rejects.toMatchObject({ status: 403 });
		await expect(disconnectEventRoute(rebound, input.id, input.token)).rejects.toMatchObject({ status: 403 });
		await expect(registerEventRoute({ ...caller, authHostId: undefined }, input)).rejects.toMatchObject({
			status: 403,
		});
		await expect(registerEventRoute(caller, input)).resolves.toMatchObject({ id: input.id });
	});

	it("lists active reservations without accumulating disconnected history", async () => {
		for (let i = 0; i < 3; i++) {
			const input = routeInput();
			await registerEventRoute(caller, input);
			await disconnectEventRoute(caller, input.id, input.token);
		}
		const active = routeInput();
		await registerEventRoute(caller, active);
		expect(await db.select().from(s.agentEventRoute)).toHaveLength(4);
		expect((await listEventRoutes(caller)).map((route) => route.id)).toEqual([active.id]);
	});

	it("keeps different recipient agents on their own machines and rejects crossed credentials", async () => {
		const a = routeInput();
		const b = routeInput({ hostId: hostTwo, sessionId: "session-two", token: "c".repeat(64) });
		await registerEventRoute(caller, a);
		const otherCaller = { ...caller, agentId: agentA };
		await registerEventRoute(otherCaller, b);
		await append("both-machines", [agentA, agentB]);
		await expect(
			assertEventRoute(caller, a.id, a.token, { chatId, generation: source.generation }),
		).resolves.toMatchObject({
			hostId: hostOne,
			sessionId: "session-one",
		});
		await expect(
			assertEventRoute(otherCaller, b.id, b.token, { chatId, generation: source.generation }),
		).resolves.toMatchObject({
			hostId: hostTwo,
			sessionId: "session-two",
		});
		await expect(
			assertEventRoute(caller, b.id, b.token, { chatId, generation: source.generation }),
		).rejects.toMatchObject({ status: 403 });
		await expect(
			assertEventRoute(caller, a.id, b.token, { chatId, generation: source.generation }),
		).rejects.toMatchObject({ status: 403 });
		expect((await listEventRoutes(caller)).map((route) => route.id)).toEqual([a.id]);
		expect(JSON.stringify(await listEventRoutes(caller))).not.toContain(a.token);
		expect((await readAgentEvents(caller, "0", { chatId, generation: source.generation })).events).toHaveLength(1);
	});
	it("reserves a shared agent and scope globally even when the owning machine goes offline", async () => {
		const a = routeInput();
		await registerEventRoute(caller, a);
		await db
			.update(s.agentEventRoute)
			.set({ lastSeenAt: new Date(0) })
			.where(eq(s.agentEventRoute.id, a.id));
		await expect(
			registerEventRoute(caller, routeInput({ hostId: hostTwo, sessionId: "other" })),
		).rejects.toMatchObject({ status: 409 });
		await append("while-offline");
		expect((await readAgentEvents(caller, "0", { chatId, generation: source.generation })).events).toHaveLength(1);
		await expect(registerEventRoute(caller, a)).resolves.toMatchObject({ id: a.id, hostId: hostOne });
	});
	it("makes concurrent claims from two machines choose exactly one destination", async () => {
		const results = await Promise.allSettled([
			registerEventRoute(caller, routeInput()),
			registerEventRoute(caller, routeInput({ hostId: hostTwo, sessionId: "second" })),
		]);
		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
		expect((await listEventRoutes(caller)).filter((route) => route.active)).toHaveLength(1);
	});
	it("retries a lost registration receipt without moving the destination or checkpoint", async () => {
		const input = routeInput();
		await registerEventRoute(caller, input);
		await append("later");
		expect(await registerEventRoute(caller, { ...input, startNextSeqNum: "1" })).toMatchObject({
			id: input.id,
			version: 2,
			source,
			startNextSeqNum: "0",
		});
		await expect(registerEventRoute(caller, { ...input, hostId: hostTwo })).rejects.toMatchObject({ status: 409 });
		await expect(registerEventRoute(caller, { ...input, sessionId: "fork" })).rejects.toMatchObject({ status: 409 });
		await expect(registerEventRoute(caller, { ...input, token: "d".repeat(64) })).rejects.toMatchObject({
			status: 409,
		});
	});
	it("requires destination credentials to release a reservation and revokes the old stream", async () => {
		const input = routeInput();
		await registerEventRoute(caller, input);
		await expect(disconnectEventRoute(caller, input.id, "e".repeat(64))).rejects.toMatchObject({ status: 403 });
		await disconnectEventRoute(caller, input.id, input.token);
		await expect(
			assertEventRoute(caller, input.id, input.token, { chatId, generation: source.generation }),
		).rejects.toMatchObject({ status: 403 });
		await expect(registerEventRoute(caller, input)).rejects.toMatchObject({ status: 409 });
		await expect(
			registerEventRoute(caller, routeInput({ hostId: hostTwo, sessionId: "replacement" })),
		).resolves.toMatchObject({ hostId: hostTwo });
	});
	it("prevents a valid route token from selecting a different scope or session", async () => {
		const input = routeInput();
		await registerEventRoute(caller, input);
		await expect(assertEventRoute(caller, input.id, input.token, { swarmId })).rejects.toMatchObject({ status: 403 });
		await expect(registerEventRoute(caller, routeInput({ chatId: undefined, swarmId }))).rejects.toMatchObject({
			status: 409,
		});
		await expect(
			registerEventRoute(
				caller,
				routeInput({ chatId: undefined, swarmId, hostId: hostTwo, sessionId: "swarm-work" }),
			),
		).resolves.toMatchObject({ swarmId, hostId: hostTwo });
	});
});

describe("canonical source checkpoints", () => {
	it("never commits a reservation without its approval boundary", async () => {
		const input = routeInput({ startNextSeqNum: undefined });
		const tail = log.tail.bind(log);
		log.tail = async () => {
			throw new TypeError("S2 unavailable");
		};
		await expect(registerEventRoute(caller, input)).rejects.toThrow("S2 unavailable");
		expect(await db.select().from(s.agentEventRoute)).toHaveLength(0);
		log.tail = tail;
		await append("before-approval");
		await registerEventRoute(caller, input);
		expect((await db.select().from(s.agentEventRoute))[0]?.startNextSeqNum).toBe("1");
		await append("after-approval");
		expect((await registerEventRoute(caller, input)).startNextSeqNum).toBe("1");
		await db.update(s.agentEventRoute).set({ startNextSeqNum: null }).where(eq(s.agentEventRoute.id, input.id));
		await expect(registerEventRoute(caller, input)).rejects.toMatchObject({ code: "stream_migration_required" });
		expect((await db.select().from(s.agentEventRoute))[0]?.startNextSeqNum).toBeNull();
	});
	it("advances over filtered records, rejects future and expired positions, and fences generations", async () => {
		await append("one");
		const filter = { chatId, generation: source.generation };
		expect(await readAgentEvents({ ...caller, agentId: agentA }, "0", filter)).toMatchObject({
			version: 2,
			fromSeqNum: "0",
			nextSeqNum: "1",
			events: [],
		});
		await expect(readAgentEvents(caller, "2", filter)).rejects.toMatchObject({ code: "invalid_stream_cursor" });
		await expect(readAgentEvents(caller, "0", { ...filter, generation: crypto.randomUUID() })).rejects.toMatchObject({
			code: "source_generation_mismatch",
		});
		log.head = 1;
		await expect(readAgentEvents(caller, "0", filter)).rejects.toMatchObject({ code: "cursor_expired" });
	});
	it("captures the tail once after reservation and never writes a per-page heartbeat", async () => {
		await append("before-approval");
		const input = routeInput({ startNextSeqNum: undefined });
		const registered = await registerEventRoute(caller, input);
		expect(registered.startNextSeqNum).toBe("1");
		await append("after-approval");
		expect((await registerEventRoute(caller, input)).startNextSeqNum).toBe("1");
		const before = (await db.select().from(s.agentEventRoute))[0]?.lastSeenAt;
		await assertEventRoute(caller, input.id, input.token, { chatId, generation: source.generation });
		await assertEventRoute(caller, input.id, input.token, { chatId, generation: source.generation });
		expect((await db.select().from(s.agentEventRoute))[0]?.lastSeenAt).toEqual(before);
	});
});

it("refreshes hasMore after a bounded read races with new appends", async () => {
	await append("initial");
	const read = log.read.bind(log);
	log.read = async (from, count) => {
		if (count === 100) for (let i = 0; i < 105; i++) await append(`racing-${i}`);
		return read(from, count);
	};
	const page = await readAgentEvents(caller, "0", { chatId, generation: source.generation });
	expect(page).toMatchObject({ nextSeqNum: "100", hasMore: true });
});
it("cancels an approval boundary read and releases the reservation transaction", async () => {
	const abort = new AbortController();
	let started!: () => void;
	const ready = new Promise<void>((resolve) => {
		started = resolve;
	});
	const original = log.tail.bind(log);
	log.tail = async (signal?: AbortSignal) => {
		started();
		return new Promise<string>((_resolve, reject) => {
			if (!signal) {
				reject(new Error("Missing cancellation signal"));
				return;
			}
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	};
	const input = routeInput({ startNextSeqNum: undefined });
	const attempt = registerEventRoute(caller, input, abort.signal);
	const rejected = expect(attempt).rejects.toThrow();
	await ready;
	abort.abort();
	await rejected;
	expect(await listEventRoutes(caller)).toEqual([]);
	log.tail = original;
	await expect(registerEventRoute(caller, input)).resolves.toMatchObject({ active: true });
});
it("normalizes uppercase destination UUIDs before saving or retrying approval", async () => {
	const { EventRouteRegistrationInput } = await import("@server/schemas/events");
	const raw = routeInput({ hostId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", id: crypto.randomUUID().toUpperCase() });
	const normalized = EventRouteRegistrationInput.parse(raw);
	const first = await registerEventRoute(caller, normalized);
	expect(await registerEventRoute(caller, EventRouteRegistrationInput.parse(raw))).toEqual(first);
	expect(first.hostId).toBe(raw.hostId.toLowerCase());
});

vi.mock("@server/features/auth/auth", () => ({ auth: { api: { revokeAgent: async () => Response.json({}) } } }));
it("releases old routes on a persistent runtime replacement and rejects stale registration", async () => {
	const { bindPersistentAgentRuntime } = await import("@server/features/agents/agent-runtime-binding");
	const now = new Date();
	const oldRuntime = crypto.randomUUID(),
		newRuntime = crypto.randomUUID();
	await db
		.insert(s.agentHost)
		.values({ id: caller.authHostId, name: "host", userId, status: "active", createdAt: now, updatedAt: now });
	await db.insert(s.agentAuth).values(
		[oldRuntime, newRuntime].map((id) => ({
			id,
			name: "runtime",
			userId,
			hostId: caller.authHostId,
			status: "active",
			mode: "delegated",
			publicKey: `key-${id}`,
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.update(s.agentProfile).set({ agentAuthId: oldRuntime }).where(eq(s.agentProfile.id, agentB));
	const oldCaller = { ...caller, authRuntimeId: oldRuntime };
	await registerEventRoute(oldCaller, routeInput());
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ABCD-1234"));
	await db.insert(s.approvalRequest).values({
		id: crypto.randomUUID(),
		method: "device_authorization",
		agentId: newRuntime,
		status: "approved",
		userCodeHash: Buffer.from(digest).toString("base64url"),
		bindingMessage: 'Bind this runtime to persistent profile "agent-1".',
		interval: 5,
		expiresAt: new Date(Date.now() + 60000),
		createdAt: now,
		updatedAt: now,
	});
	expect(
		await bindPersistentAgentRuntime({
			targetAgentId: agentB,
			agentId: newRuntime,
			userCode: "ABCD-1234",
			userId,
			headers: new Headers(),
		}),
	).toMatchObject({ ok: true });
	expect(await listEventRoutes(caller)).toEqual([]);
	await expect(registerEventRoute(oldCaller, routeInput())).rejects.toMatchObject({ status: 403 });
	await expect(registerEventRoute({ ...caller, authRuntimeId: newRuntime }, routeInput())).resolves.toMatchObject({
		active: true,
	});
});

it("rejects a tampered v2 envelope before emitting references or hydrating content", async () => {
	const { signConversationRecord } = await import("@server/features/chat/chat-message");
	const { readEventRecord } = await import("./store");
	const { createAgentEventStream } = await import("./stream");
	vi.stubEnv("YELLO_E2E_LOCAL_S2", "1");
	try {
		await append("signed");
		const row = log.rows[0];
		if (!row) throw new Error("Missing record");
		const message = JSON.parse(row.body);
		const fields = {
			version: 2,
			source,
			kind: "chat.message",
			eventId: message.clientMessageId,
			operation: { key: "operation", requestDigest: "digest", digestKeyId: "key" },
			actor: { userId, agentId: agentA, displayName: "Sender" },
			audience: { userIds: [userId] },
			notify: { userIds: [userId], agentIds: [agentB] },
			createdAt: row.timestamp,
			payload: { message, revealGrantIds: [] },
		};
		const envelope = { ...fields, signature: await signConversationRecord(fields) };
		envelope.audience.userIds = [];
		row.body = JSON.stringify(envelope);
		await expect(readAgentEvents(caller, "0", { chatId, generation: source.generation })).rejects.toMatchObject({
			code: "stream_format_error",
		});
		await expect(readEventRecord(caller, "0", { chatId, generation: source.generation })).rejects.toMatchObject({
			code: "stream_format_error",
		});
		const reader = createAgentEventStream({
			source,
			after: "0",
			signal: new AbortController().signal,
			follow: (from, signal) => log.follow(from, signal),
			authorize: async () => caller,
			batchMs: 0,
		}).getReader();
		const output = new TextDecoder().decode((await reader.read()).value);
		expect(output).toContain('"code":"stream_format_error"');
		expect(output).not.toContain("yello.events");
		expect((await reader.read()).done).toBe(true);
	} finally {
		vi.unstubAllEnvs();
	}
});

it("delivers PostgreSQL board events and hydrates the referenced brief revision", async () => {
	process.env.YELLO_E2E_LOCAL_S2 = "1";
	process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
	const { writeSwarm } = await import("@server/features/swarms/store");
	const { readEventRecord, openEventSource } = await import("./store");
	const { createAgentEventStream } = await import("./stream");
	await writeSwarm(
		swarmId,
		{ userId, agentId: null },
		{ kind: "brief", body: "First goal", revision: 0, clientOperationId: "brief-1" },
	);
	await writeSwarm(
		swarmId,
		{ userId, agentId: null },
		{ kind: "brief", body: "Revised goal", revision: 1, clientOperationId: "brief-2" },
	);
	const page = await readAgentEvents(caller, "0", { swarmId });
	expect(page).toMatchObject({
		source: swarmSource,
		fromSeqNum: "0",
		nextSeqNum: "2",
		events: [{ kind: "board.brief" }, { kind: "board.brief" }],
	});
	expect(await readEventRecord(caller, "0", { swarmId })).toMatchObject({
		content: { brief: { body: "First goal", revision: 1 } },
	});
	expect(log.rows).toHaveLength(0);
	const opened = await openEventSource(caller, { swarmId });
	const abort = new AbortController();
	const stream = createAgentEventStream({
		source: opened.source,
		after: "0",
		signal: abort.signal,
		follow: opened.backend.follow.bind(opened.backend),
		authorize: async () => caller,
	});
	const reader = stream.getReader();
	const batch = await reader.read();
	expect(new TextDecoder().decode(batch.value)).toContain('"kind":"board.brief"');
	await reader.cancel();
	await db.update(s.swarmMember).set({ status: "removed" }).where(eq(s.swarmMember.agentProfileId, agentB));
	await expect(readEventRecord(caller, "0", { swarmId })).rejects.toMatchObject({ status: 404 });
});
