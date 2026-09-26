import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { type AppendInput, type ReadRecord, S2Error } from "@s2-dev/streamstore";
import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const s2 = vi.hoisted(() => ({
	streams: new Map<string, ReadRecord[]>(),
	configs: new Map<string, unknown>(),
	appends: 0,
	loseAck: 0,
}));

vi.mock("@server/infra/s2", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/infra/s2")>()),
	getS2Basin: () => ({
		streams: {
			create: async ({ stream, config }: { stream: string; config: unknown }) => {
				if (s2.streams.has(stream)) throw new S2Error({ message: "Exists", status: 409 });
				s2.streams.set(stream, []);
				s2.configs.set(stream, config);
			},
		},
		stream: (name: string) => {
			const records = () => {
				const found = s2.streams.get(name);

				if (!found) throw new S2Error({ message: "Missing stream", status: 404 });

				return found;
			};

			return {
				// Like the production basin, an append creates a missing stream with default config.
				append: async (input: AppendInput) => {
					const found = s2.streams.get(name) ?? [];
					s2.streams.set(name, found);
					const start = found.length;
					s2.appends++;

					for (const record of input.records)
						found.push({ seqNum: found.length, body: String(record.body), headers: [], timestamp: new Date() });

					if (s2.loseAck && s2.loseAck--) throw new S2Error({ message: "Connection reset", status: 503 });

					return { start: { seqNum: start }, end: { seqNum: found.length } };
				},
				checkTail: async () => ({ tail: { seqNum: records().length } }),
				readSession: async (input: { start: { from: { seqNum: number } } }) =>
					(async function* () {
						yield* records().slice(input.start.from.seqNum);
					})(),
			};
		},
	}),
}));

vi.mock("@server/features/chat-discovery/fanout", () => ({ publishDiscoveryInvalidation: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { publishDiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { InboxEntry } from "@server/protocol/events";
import events from "./events";
import inbox from "./inbox";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const stranger = "10000000-0000-4000-8000-000000000002";

const alpha = "20000000-0000-4000-8000-000000000001";

const beta = "20000000-0000-4000-8000-000000000002";

const ephemeral = "20000000-0000-4000-8000-000000000003";

const foreign = "20000000-0000-4000-8000-000000000004";

const runtimeId = (id: string) => id.replace(/^2/, "4");

let routeOutcome: "matches" | "does_not_match" | "insufficient_context" | "partial" | "down" = "matches";

const providerCalls: Array<{ questions: Record<string, unknown> }> = [];

type Caller = { user: string } | { agent: string; capabilities?: string[] } | null;

async function call(path: string, as: Caller, init: { method?: string; body?: unknown } = {}) {
	const userId = as === null ? null : "user" in as ? as.user : as.agent === foreign ? stranger : owner;
	const user = userId ? { id: userId, name: "Owner", email: "owner@example.test" } : null;

	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", user);
			c.set("agent", null);
			c.set("activeOrganizationId", null);
			c.set(
				"agentSession",
				as && "agent" in as
					? ({
							user,
							userId,
							agent: {
								id: runtimeId(as.agent),
								capabilityGrants: (as.capabilities ?? ["events:subscribe"]).map((capability) => ({
									capability,
									status: "active",
								})),
							},
						} as unknown as NonNullable<AuthType["agentSession"]>)
					: null,
			);
			await next();
		})
		.route("/events", events)
		.route("/inbox", inbox)
		.request(path, {
			method: init.method ?? "GET",
			headers: { "content-type": "application/json" },
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		});
}

async function subscribe(agent: string, rule: { type: string; key?: string; instruction?: string }) {
	const response = await call(
		"/inbox/subscriptions",
		{ agent },
		{ method: "POST", body: { type: rule.type, key: rule.key ?? null, instruction: rule.instruction ?? null } },
	);

	expect(response.status).toBe(200);

	return (await response.json()) as { id: string };
}

function gmail(id = "msg-1", key = "gmail-inbox-42") {
	return { id, type: "gmail", key, payload: { from: "a@example.test", subject: "Hi" } };
}

async function publish(event: ReturnType<typeof gmail>, subscriptionId?: string, as: Caller = { user: owner }) {
	return call("/events", as, { method: "POST", body: { event, ...(subscriptionId && { subscriptionId }) } });
}

async function published(event: ReturnType<typeof gmail>, subscriptionId?: string) {
	const response = await publish(event, subscriptionId);
	expect(response.status).toBe(200);

	return (await response.json()) as {
		deliveries: { agentId: string; subscriptionId: string; deliveryId: string; status: string }[];
		unevaluated: { subscriptionId: string; reason: string }[];
	};
}

async function state(agent: string) {
	return (await (await call("/inbox", { agent })).json()) as {
		generation: string;
		tail: string;
		ackPosition: string;
		owner: unknown;
	};
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30000);

afterAll(() => client.close());

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

beforeEach(async () => {
	s2.streams.clear();
	s2.configs.clear();
	s2.appends = 0;
	s2.loseAck = 0;
	vi.mocked(publishDiscoveryInvalidation).mockClear();
	vi.stubEnv("TYPESAFE_API_KEY", "synthetic-test-key");
	vi.stubEnv("AUTUMN_SECRET_KEY", "");
	routeOutcome = "matches";
	providerCalls.length = 0;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url, init) => {
			const body = JSON.parse(String(init.body));
			providerCalls.push(body);

			if (routeOutcome === "down") return new Response("unavailable", { status: 503 });

			// A confident match that omits the other options' probabilities.
			if (routeOutcome === "partial")
				return Response.json({
					model: "jev-test",
					usage: { input_tokens: 10, output_tokens: 5 },
					answers: Object.fromEntries(
						Object.keys(body.questions).map((id) => [
							id,
							{ type: "choice", choice: "matches", confidence: 0.95, probabilities: { matches: 1 } },
						]),
					),
				});

			return Response.json({
				model: "jev-test",
				usage: { input_tokens: 10, output_tokens: 5 },
				answers: Object.fromEntries(
					Object.keys(body.questions).map((id) => [
						id,
						{
							type: "choice",
							choice: routeOutcome,
							confidence: 0.95,
							probabilities: Object.fromEntries(
								(["matches", "does_not_match", "insufficient_context"] as const).map((choice) => [
									choice,
									choice === routeOutcome ? 0.98 : 0.01,
								]),
							),
						},
					]),
				),
			});
		}),
	);

	await db.delete(s.user);
	const now = new Date();
	await db.insert(s.user).values(
		[owner, stranger].map((id, i) => ({
			id,
			name: `Owner ${i}`,
			username: `owner${i}`,
			email: `${i}@example.test`,
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.agentHost).values({ id: "event-host", createdAt: now, updatedAt: now }).onConflictDoNothing();

	const agents = [
		{ id: alpha, userId: owner, kind: "persistent" as const },
		{ id: beta, userId: owner, kind: "persistent" as const },
		{ id: ephemeral, userId: owner, kind: "ephemeral" as const },
		{ id: foreign, userId: stranger, kind: "persistent" as const },
	];

	await db.insert(s.agentAuth).values(
		agents.map(({ id, userId }) => ({
			id: runtimeId(id),
			userId,
			name: "Agent",
			hostId: "event-host",
			publicKey: "test",
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.agentProfile).values(
		agents.map(({ id, userId, kind }, i) => ({
			id,
			name: `Agent ${i}`,
			username: `agent${i}`,
			userId,
			agentAuthId: runtimeId(id),
			visibility: "private" as const,
			kind,
			createdAt: now,
			updatedAt: now,
		})),
	);
});

describe("event subscriptions", () => {
	it("returns the existing subscription when an agent subscribes to the same rule twice", async () => {
		const first = await subscribe(alpha, { type: "gmail", key: "gmail-*" });
		const second = await subscribe(alpha, { type: "gmail", key: "gmail-*" });
		const other = await subscribe(alpha, { type: "gmail" });

		expect(second.id).toBe(first.id);
		expect(other.id).not.toBe(first.id);
		expect(await (await call("/inbox/subscriptions", { agent: alpha })).json()).toMatchObject({
			data: [
				{ id: first.id, type: "gmail", key: "gmail-*", instruction: null },
				{ id: other.id, key: null },
			],
		});
	});

	it("requires a persistent agent holding events:subscribe", async () => {
		const body = { type: "gmail", key: null, instruction: null };

		const withoutGrant = await call(
			"/inbox/subscriptions",
			{ agent: alpha, capabilities: ["chats:read"] },
			{ method: "POST", body },
		);

		expect(withoutGrant.status).toBe(403);

		const fromEphemeral = await call("/inbox/subscriptions", { agent: ephemeral }, { method: "POST", body });
		expect(fromEphemeral.status).toBe(403);
		expect(await fromEphemeral.json()).toEqual({ error: "persistent_agent_required" });

		expect((await call("/inbox/subscriptions", { user: owner }, { method: "POST", body })).status).toBe(401);
	});

	it("accepts only exact keys or trailing-star prefixes", async () => {
		for (const key of ["gmail-*-x", "*", "has space", ""]) {
			const response = await call(
				"/inbox/subscriptions",
				{ agent: alpha },
				{ method: "POST", body: { type: "gmail", key, instruction: null } },
			);

			expect(response.status, key).toBe(400);
		}

		await subscribe(alpha, { type: "gmail", key: "gmail-" });
	});

	it("caps subscriptions per agent", async () => {
		for (let i = 0; i < 20; i++) await subscribe(alpha, { type: `type-${i}` });

		const response = await call(
			"/inbox/subscriptions",
			{ agent: alpha },
			{ method: "POST", body: { type: "one-more", key: null, instruction: null } },
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "subscription_limit" });
	});

	it("needs the rule provider for new instructions, but not to repeat an existing one", async () => {
		const existing = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		vi.stubEnv("TYPESAFE_API_KEY", "");

		expect((await subscribe(alpha, { type: "gmail", instruction: "Only invoices" })).id).toBe(existing.id);

		const response = await call(
			"/inbox/subscriptions",
			{ agent: alpha },
			{ method: "POST", body: { type: "gmail", key: null, instruction: "Only receipts" } },
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "event_instructions_unavailable" });
	});

	it("lets owners list and remove their agents' subscriptions, and no one else's", async () => {
		const mine = await subscribe(alpha, { type: "gmail" });
		const theirs = await subscribe(foreign, { type: "gmail" });

		expect(await (await call("/events/subscriptions", { user: owner })).json()).toMatchObject({
			data: [{ id: mine.id, agentId: alpha }],
		});
		expect(await (await call(`/events/subscriptions?agentId=${beta}`, { user: owner })).json()).toEqual({ data: [] });
		expect((await call(`/events/subscriptions/${theirs.id}`, { user: owner }, { method: "DELETE" })).status).toBe(
			404,
		);
		expect((await call(`/events/subscriptions/${mine.id}`, { user: owner }, { method: "DELETE" })).status).toBe(200);
		expect((await call(`/inbox/subscriptions/${mine.id}`, { agent: alpha }, { method: "DELETE" })).status).toBe(404);
		expect((await call("/events/subscriptions", { agent: alpha })).status).toBe(401);
	});
});

describe("publishing events", () => {
	it("matches exact keys, prefixes, and keyless rules for the event's type", async () => {
		const exact = await subscribe(alpha, { type: "gmail", key: "gmail-inbox-42" });
		const prefix = await subscribe(beta, { type: "gmail", key: "gmail-inbox-" + "*" });
		await subscribe(beta, { type: "slack" });
		await subscribe(alpha, { type: "gmail", key: "gmail-other" });

		const result = await published(gmail());

		expect(
			result.deliveries.map(({ agentId, subscriptionId, status }) => ({ agentId, subscriptionId, status })),
		).toEqual(
			expect.arrayContaining([
				{ agentId: alpha, subscriptionId: exact.id, status: "delivered" },
				{ agentId: beta, subscriptionId: prefix.id, status: "delivered" },
			]),
		);
		expect(result.deliveries).toHaveLength(2);
		expect(publishDiscoveryInvalidation).toHaveBeenCalledWith({ profileId: alpha, inbox: true });
		expect(publishDiscoveryInvalidation).toHaveBeenCalledWith({ profileId: beta, inbox: true });

		expect((await published(gmail("msg-2", "gmail-archive-1"))).deliveries).toEqual([]);
		expect(
			(await published({ ...gmail("msg-3"), type: "slack", key: "C123" } as ReturnType<typeof gmail>)).deliveries,
		).toMatchObject([{ agentId: beta }]);
	});

	it("delivers once per agent even when several of its rules match", async () => {
		await subscribe(alpha, { type: "gmail" });
		await subscribe(alpha, { type: "gmail", key: "gmail-*" });

		expect((await published(gmail())).deliveries).toHaveLength(1);
		expect((await state(alpha)).tail).toBe("1");
	});

	it("never routes to another owner's agents", async () => {
		await subscribe(foreign, { type: "gmail" });
		const theirs = await subscribe(foreign, { type: "slack" });

		expect((await published(gmail())).deliveries).toEqual([]);
		expect((await publish(gmail(), theirs.id)).status).toBe(404);
		expect(s2.appends).toBe(0);
	});

	it("delivers straight to a targeted subscription without matching", async () => {
		const target = await subscribe(beta, { type: "calendar", instruction: "Only board meetings" });
		await subscribe(alpha, { type: "gmail" });

		const result = await published(gmail(), target.id);

		expect(result.deliveries).toMatchObject([{ agentId: beta, subscriptionId: target.id, status: "delivered" }]);
		expect(providerCalls).toHaveLength(0);
	});

	it("is idempotent per event id and type", async () => {
		await subscribe(alpha, { type: "gmail" });

		const first = await published(gmail());
		const again = await published(gmail());

		expect(again.deliveries).toEqual([{ ...first.deliveries[0], status: "duplicate" }]);
		expect(s2.appends).toBe(1);
		expect((await published({ ...gmail(), type: "gmail2" } as ReturnType<typeof gmail>)).deliveries).toEqual([]);
	});

	it("re-appends under the same delivery id when an append's acknowledgment was lost", async () => {
		await subscribe(alpha, { type: "gmail" });
		s2.loseAck = 1;

		expect((await publish(gmail())).status).toBe(500);

		const [retried] = (await published(gmail())).deliveries;
		const records = [...s2.streams.values()][0]?.map((record) => JSON.parse(record.body).deliveryId);

		expect(retried?.status).toBe("delivered");
		expect(records).toEqual([retried?.deliveryId, retried?.deliveryId]);
		expect((await published(gmail())).deliveries).toMatchObject([{ status: "duplicate" }]);
	});

	it("finishes an in-doubt delivery on retry even when its instruction no longer matches", async () => {
		const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		s2.loseAck = 1;

		expect((await publish(gmail())).status).toBe(500);

		routeOutcome = "does_not_match";
		const { deliveries } = await published(gmail());
		const records = [...s2.streams.values()][0]?.map((record) => JSON.parse(record.body));

		expect(deliveries).toMatchObject([{ agentId: alpha, subscriptionId: rule.id, status: "delivered" }]);
		expect(records?.map(({ deliveryId, instruction }) => ({ deliveryId, instruction }))).toEqual([
			{ deliveryId: deliveries[0]?.deliveryId, instruction: "Only invoices" },
			{ deliveryId: deliveries[0]?.deliveryId, instruction: "Only invoices" },
		]);
	});

	it("wakes agents whose delivery committed even when a later one fails", async () => {
		await subscribe(alpha, { type: "gmail" });
		await subscribe(beta, { type: "gmail" });
		// The first delivery's wake-up makes the next append lose its acknowledgment.
		vi.mocked(publishDiscoveryInvalidation).mockImplementationOnce(() => {
			s2.loseAck = 1;
		});

		expect((await publish(gmail())).status).toBe(500);
		expect(publishDiscoveryInvalidation).toHaveBeenCalledTimes(1);
	});

	it("rejects agent callers and oversized payloads", async () => {
		expect((await publish(gmail(), undefined, { agent: alpha })).status).toBe(401);

		const huge = { ...gmail(), payload: { from: "x".repeat(33 * 1024), subject: "" } };
		expect((await publish(huge)).status).toBe(400);
	});
});

describe("instruction routing", () => {
	it("evaluates every instructed candidate in one provider call", async () => {
		const invoices = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		const receipts = await subscribe(beta, { type: "gmail", instruction: "Only receipts" });

		const result = await published(gmail());

		expect(providerCalls).toHaveLength(1);
		expect(Object.keys(providerCalls[0]?.questions ?? {}).sort()).toEqual([invoices.id, receipts.id].sort());
		expect(result.deliveries).toHaveLength(2);
		expect(result.unevaluated).toEqual([]);
	});

	it("skips the provider for agents a plain rule already selected", async () => {
		await subscribe(alpha, { type: "gmail" });
		await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });

		expect((await published(gmail())).deliveries).toHaveLength(1);
		expect(providerCalls).toHaveLength(0);
	});

	it("does not deliver a non-match and reports undecided instructions", async () => {
		const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });

		routeOutcome = "does_not_match";
		expect(await published(gmail("a"))).toEqual({ eventId: "a", deliveries: [], unevaluated: [] });

		routeOutcome = "insufficient_context";
		expect((await published(gmail("b"))).unevaluated).toEqual([{ subscriptionId: rule.id, reason: "uncertain" }]);

		routeOutcome = "down";
		expect((await published(gmail("c"))).unevaluated).toEqual([{ subscriptionId: rule.id, reason: "unavailable" }]);

		routeOutcome = "partial";
		expect((await published(gmail("c"))).unevaluated).toEqual([{ subscriptionId: rule.id, reason: "unavailable" }]);

		routeOutcome = "matches";
		expect((await published(gmail("c"))).deliveries).toMatchObject([{ agentId: alpha, status: "delivered" }]);
		expect(s2.appends).toBe(1);
	});
});

describe("event inbox", () => {
	it("streams deliveries from a position and advances a fenced, monotonic ack cursor", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		await published(gmail("two"));

		const inboxState = await state(alpha);
		expect(inboxState).toMatchObject({ tail: "2", ackPosition: "0", owner: null });

		const claimed = await call(
			"/inbox/owner",
			{ agent: alpha },
			{ method: "POST", body: { ownerId: crypto.randomUUID(), context: "claude:abc", expectedOwnerId: null } },
		);

		expect(claimed.status).toBe(200);
		const owner = (await claimed.json()) as { ownerId: string; fencingToken: string; generation: string };

		const stream = await call(`/inbox/stream?generation=${inboxState.generation}&position=1`, { agent: alpha });
		const frames = (await stream.text()).split("\n").filter((line) => line.startsWith("data:"));
		expect(frames.map((line) => InboxEntry.parse(JSON.parse(line.slice(5))))).toMatchObject([
			{ position: "1", record: { type: "event.delivery", agentId: alpha, event: { id: "two" }, instruction: null } },
		]);

		const ack = (nextPosition: string, proof = owner) =>
			call(
				"/inbox/ack",
				{ agent: alpha },
				{
					method: "POST",
					body: {
						ownerId: proof.ownerId,
						fencingToken: proof.fencingToken,
						generation: inboxState.generation,
						nextPosition,
					},
				},
			);

		expect(await (await ack("2")).json()).toEqual({ ackPosition: "2" });
		expect(await (await ack("1")).json()).toEqual({ ackPosition: "2" });
		expect((await state(alpha)).ackPosition).toBe("2");
		expect((await ack("3")).status).toBe(409);
		expect((await ack("2", { ...owner, fencingToken: crypto.randomUUID() })).status).toBe(403);
	});

	it("fences out the previous owner when another context claims the inbox", async () => {
		await subscribe(alpha, { type: "gmail" });

		const claim = async (ownerId: string, expectedOwnerId: string | null) =>
			call("/inbox/owner", { agent: alpha }, { method: "POST", body: { ownerId, context: "ctx", expectedOwnerId } });

		const first = crypto.randomUUID();
		const second = crypto.randomUUID();
		const proof = (await (await claim(first, null)).json()) as { fencingToken: string };

		expect((await claim(second, null)).status).toBe(409);
		expect((await claim(second, first)).status).toBe(200);
		expect(
			(
				await call(
					"/inbox/owner/check",
					{ agent: alpha },
					{ method: "POST", body: { ownerId: first, fencingToken: proof.fencingToken } },
				)
			).status,
		).toBe(403);
	});

	it("lets another session claim once the owner's lease lapses or the owner releases it", async () => {
		await subscribe(alpha, { type: "gmail" });

		const claim = async (ownerId: string) =>
			call(
				"/inbox/owner",
				{ agent: alpha },
				{ method: "POST", body: { ownerId, context: ownerId, expectedOwnerId: null } },
			);

		const first = crypto.randomUUID();
		const proof = (await (await claim(first)).json()) as { fencingToken: string };

		const heartbeat = () =>
			call(
				"/inbox/owner/check",
				{ agent: alpha },
				{ method: "POST", body: { ownerId: first, fencingToken: proof.fencingToken } },
			);

		expect((await claim(crypto.randomUUID())).status).toBe(409);

		// A lapsed lease is claimable; the heartbeat renews it until then.
		await db.update(s.agentEventInbox).set({ leaseExpiresAt: new Date(Date.now() - 1000) });
		expect((await heartbeat()).status).toBe(200);
		expect((await claim(crypto.randomUUID())).status).toBe(409);

		await db.update(s.agentEventInbox).set({ leaseExpiresAt: new Date(Date.now() - 1000) });
		const second = crypto.randomUUID();
		const secondProof = (await (await claim(second)).json()) as { fencingToken: string };
		expect((await heartbeat()).status).toBe(403);

		const release = await call(
			"/inbox/owner/release",
			{ agent: alpha },
			{ method: "POST", body: { ownerId: second, fencingToken: secondProof.fencingToken } },
		);

		expect(await release.json()).toEqual({ released: true });
		expect((await state(alpha)).owner).toBeNull();
		expect((await claim(crypto.randomUUID())).status).toBe(200);
	});

	it("creates the inbox stream with its retention when the agent first subscribes", async () => {
		await subscribe(alpha, { type: "gmail" });
		await subscribe(alpha, { type: "slack" });

		const { generation } = await state(alpha);
		expect([...s2.configs]).toEqual([
			[`agents/${alpha}/events/${generation}`, { retentionPolicy: { ageSecs: 10 * 24 * 60 * 60 } }],
		]);
		expect((await call(`/inbox/stream?generation=${crypto.randomUUID()}&position=0`, { agent: alpha })).status).toBe(
			409,
		);
	});

	it("is absent until the agent subscribes", async () => {
		const response = await call("/inbox", { agent: alpha });

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "inbox_not_found" });
	});
});
