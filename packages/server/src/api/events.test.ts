import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { type AppendInput, type ReadRecord, S2Error } from "@s2-dev/streamstore";
import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const authBoundary = vi.hoisted(() => ({ afterProfile: undefined as undefined | (() => Promise<void>) }));

const s2 = vi.hoisted(() => ({
	streams: new Map<string, ReadRecord[]>(),
	configs: new Map<string, unknown>(),
	fences: new Map<string, string>(),
	appends: 0,
	loseAck: 0,
	loseAckStatus: 503,
	resetBeforeAppend: false,
	provisionHook: undefined as undefined | (() => void | Promise<void>),
	tailHook: undefined as undefined | (() => void | Promise<void>),
	loseCreateAck: false,
	deleteHook: undefined as undefined | ((signal?: AbortSignal) => Promise<void>),
	deleted: [] as string[],
}));

vi.mock("@server/infra/s2", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/infra/s2")>()),
	deleteS2Stream: async (name: string, _basin: undefined, signal?: AbortSignal) => {
		await s2.deleteHook?.(signal);
		s2.deleted.push(name);
		s2.streams.delete(name);
		s2.configs.delete(name);
		s2.fences.delete(name);
	},
	getS2Basin: () => ({
		streams: {
			create: async ({ stream, config }: { stream: string; config: unknown }) => {
				await s2.provisionHook?.();

				if (s2.streams.has(stream)) throw new S2Error({ message: "Exists", status: 409 });
				s2.streams.set(stream, []);
				s2.configs.set(stream, config);

				if (s2.loseCreateAck) throw new S2Error({ message: "Lost create acknowledgment", status: 503 });
			},
			reconfigure: async ({ stream, retentionPolicy }: { stream: string; retentionPolicy: unknown }) => {
				if (!s2.streams.has(stream)) throw new S2Error({ message: "Missing stream", status: 404 });
				s2.configs.set(stream, { retentionPolicy });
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
					if (s2.resetBeforeAppend) {
						s2.streams.delete(name);
						s2.fences.delete(name);
						s2.configs.delete(name);
						s2.resetBeforeAppend = false;
					}

					const found = s2.streams.get(name) ?? [];
					s2.streams.set(name, found);

					if (input.matchSeqNum !== found.length) throw new S2Error({ message: "Sequence mismatch", status: 412 });

					if (input.fencingToken !== undefined && input.fencingToken !== (s2.fences.get(name) ?? ""))
						throw new S2Error({ message: "Fence mismatch", status: 412 });
					const start = found.length;

					for (const record of input.records) {
						const text = (value: string | Uint8Array) =>
							typeof value === "string" ? value : new TextDecoder().decode(value);

						const headers = record.headers?.map(([key, value]) => [text(key), text(value)] as const) ?? [];

						if (headers.some(([key, value]) => key === "" && value === "fence"))
							s2.fences.set(name, String(record.body));
						else s2.appends++;
						found.push({
							seqNum: found.length,
							body: String(record.body),
							headers,
							timestamp: new Date(),
						});
					}

					if (s2.loseAck && s2.loseAck--)
						throw new S2Error({ message: "Lost acknowledgment", status: s2.loseAckStatus });

					return { start: { seqNum: start }, end: { seqNum: found.length } };
				},
				checkTail: async () => {
					await s2.tailHook?.();

					return { tail: { seqNum: records().length } };
				},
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
	const { relations } = await import("@server/db/relations");
	const databaseUrl = process.env.YELLO_EVENTS_TEST_DATABASE_URL;

	if (databaseUrl) {
		const url = new URL(databaseUrl);

		if (url.pathname !== "/yello_events_test" || !["localhost", "127.0.0.1"].includes(url.hostname))
			throw new Error("Event tests require the isolated local yello_events_test database");
		const { Pool } = await import("pg");
		const { drizzle } = await import("drizzle-orm/node-postgres");
		const pool = new Pool({ connectionString: databaseUrl, max: 5 });

		return {
			db: drizzle({ client: pool, relations }),
			dbPool: { exec: (statement: string) => pool.query(statement), close: () => pool.end() },
		};
	}

	if (process.env.YELLO_EVENTS_REQUIRE_DATABASE === "1") throw new Error("Native event test database is required");
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => {
	const auth = await import("@server/features/auth/middleware");

	return {
		...auth,
		requireAuth: (...args: Parameters<typeof auth.requireAuth>) =>
			auth.requireAuth(args[0], async () => {
				const hook = authBoundary.afterProfile;
				authBoundary.afterProfile = undefined;
				await hook?.();
				await args[1]();
			}),
	};
});

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { db, dbPool } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as s from "@server/db/schema";
import { lockOwnedAgent } from "@server/features/agents/owned-agent-management";
import { publishDiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import * as ruleBilling from "@server/features/communication-rules/billing";
import * as eventAuthority from "@server/features/events/authority";
import * as attempts from "@server/features/events/delivery-attempts";
import { ensureInbox } from "@server/features/events/inbox";
import * as publication from "@server/features/events/publication";
import { pruneEventPublications } from "@server/features/events/retention";
import * as routing from "@server/features/events/router";
import { processInboxStreamCleanups, withPreparedInboxStreams } from "@server/features/events/stream-registry";
import { resetRateLimitMemory } from "@server/infra/rate-limit";
import { InboxEntry } from "@server/protocol/events";
import { eq, sql } from "drizzle-orm";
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

let providerHook: (() => Promise<void>) | undefined;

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

async function subscribe(agent: string, rule: { type: string; key?: string; instruction?: string | null }) {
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
	if (process.env.YELLO_EVENTS_TEST_DATABASE_URL)
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30000);

afterAll(() => client.close());

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

beforeEach(async () => {
	authBoundary.afterProfile = undefined;
	s2.tailHook = undefined;
	s2.streams.clear();
	s2.configs.clear();
	s2.fences.clear();
	s2.appends = 0;
	s2.loseAck = 0;
	s2.loseAckStatus = 503;
	s2.resetBeforeAppend = false;
	s2.provisionHook = undefined;
	s2.loseCreateAck = false;
	s2.deleteHook = undefined;
	s2.deleted.length = 0;
	vi.mocked(publishDiscoveryInvalidation).mockClear();
	vi.stubEnv("TYPESAFE_API_KEY", "synthetic-test-key");
	vi.stubEnv("AUTUMN_SECRET_KEY", "");
	routeOutcome = "matches";
	providerCalls.length = 0;
	providerHook = undefined;
	resetRateLimitMemory();
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url, init) => {
			const body = JSON.parse(String(init.body));
			providerCalls.push(body);
			await providerHook?.();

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
	await db.delete(s.agentEventInboxDeletion);
	await db.delete(s.eventInboxStream);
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
	await db
		.insert(s.agentHost)
		.values({ id: "event-host", createdAt: now, updatedAt: now })
		.onConflictDoUpdate({ target: s.agentHost.id, set: { status: "active", expiresAt: null, userId: null } });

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
	await db.insert(s.agentCapabilityGrant).values(
		agents.map(({ id }) => ({
			agentId: runtimeId(id),
			capability: "events:subscribe",
			status: "active",
			createdAt: now,
			updatedAt: now,
		})),
	);
});

describe("event subscriptions", () => {
	it("denies retained reads, ACKs, and rule operations when a grant is narrowed without an evaluator", async () => {
		const rule = await subscribe(alpha, { type: "gmail" });
		await published(gmail());
		const original = await state(alpha);

		const claimed = (await (
			await call(
				"/inbox/owner",
				{ agent: alpha },
				{
					method: "POST",
					body: { ownerId: crypto.randomUUID(), context: "ctx", expectedOwnerId: null },
				},
			)
		).json()) as { ownerId: string; fencingToken: string };

		await db
			.update(s.agentCapabilityGrant)
			.set({ constraints: JSON.stringify({ type: { eq: "calendar" } }) })
			.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));

		const requests = [
			{ path: "/inbox" },
			{ path: "/inbox/subscriptions" },
			{ path: `/inbox/stream?generation=${original.generation}&position=1` },
			{
				path: "/inbox/ack",
				method: "POST",
				body: {
					ownerId: claimed.ownerId,
					fencingToken: claimed.fencingToken,
					generation: original.generation,
					nextPosition: "2",
				},
			},
			{ path: "/inbox/subscriptions", method: "POST", body: { type: "calendar", key: null, instruction: null } },
			{ path: `/inbox/subscriptions/${rule.id}`, method: "DELETE" },
		];

		for (const request of requests) {
			const response = await call(request.path, { agent: alpha }, request);
			expect(response.status, request.path).toBe(403);
			expect(await response.json()).toEqual({ error: "event_authority_unavailable" });
		}

		expect((await db.query.agentEventInbox.findFirst({ where: { agentId: { eq: alpha } } }))?.ackPosition).toBe(1);
		expect((await db.query.eventSubscription.findMany()).map(({ id }) => id)).toEqual([rule.id]);
		expect((await published(gmail("after-narrowing"))).deliveries).toEqual([]);
	});

	it.each([null, "null", "{}"])(
		"accepts an explicitly unrestricted grant with constraints %s",
		async (constraints) => {
			await db
				.update(s.agentCapabilityGrant)
				.set({ constraints })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			await subscribe(alpha, { type: "gmail" });
			expect((await published(gmail())).deliveries).toHaveLength(1);
			expect((await call("/inbox", { agent: alpha })).status).toBe(200);
		},
	);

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

	it.each(["kind", "binding"])("rejects a subscribe request whose %s changed after authentication", async (change) => {
		const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));

		await db
			.update(s.agentProfile)
			.set(change === "kind" ? { kind: "ephemeral" } : { agentAuthId: null })
			.where(eq(s.agentProfile.id, alpha));
		await expect(routing.subscribe(snapshot!, { type: "gmail", key: null, instruction: null })).rejects.toMatchObject(
			{
				code: change === "kind" ? "persistent_agent_required" : "event_authority_unavailable",
			},
		);
		expect(await db.select().from(s.eventSubscription)).toEqual([]);
	});

	it.each(["claim", "renew", "release", "ack"] as const)(
		"rejects %s by a runtime retired after authentication resolved its profile",
		async (action) => {
			await subscribe(alpha, { type: "gmail" });
			await published(gmail());

			const claimed = await call(
				"/inbox/owner",
				{ agent: alpha },
				{
					method: "POST",
					body: { ownerId: "60000000-0000-4000-8000-000000000001", context: "test", expectedOwnerId: null },
				},
			);

			expect(claimed.status).toBe(200);
			const { ownerId, fencingToken, generation } = await claimed.json();
			const proof = { ownerId, fencingToken };
			const before = await db.select().from(s.agentEventInbox);
			await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, beta));
			authBoundary.afterProfile = async () => {
				await db
					.update(s.agentProfile)
					.set({ agentAuthId: runtimeId(beta) })
					.where(eq(s.agentProfile.id, alpha));
			};

			const path =
				action === "claim"
					? "/owner"
					: action === "renew"
						? "/owner/check"
						: action === "release"
							? "/owner/release"
							: "/ack";

			const response = await call(
				`/inbox${path}`,
				{ agent: alpha },
				{
					method: "POST",
					body:
						action === "claim"
							? {
									ownerId: "60000000-0000-4000-8000-000000000002",
									context: "test",
									expectedOwnerId: "60000000-0000-4000-8000-000000000001",
								}
							: action === "ack"
								? { ...proof, generation, nextPosition: "2" }
								: proof,
				},
			);

			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ error: "event_authority_unavailable" });
			expect(await db.select().from(s.agentEventInbox)).toEqual(before);
		},
	);

	it("rolls back an ACK whose grant expires during the storage tail check", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail());

		const claimed = await call(
			"/inbox/owner",
			{ agent: alpha },
			{
				method: "POST",
				body: { ownerId: "60000000-0000-4000-8000-000000000001", context: "test", expectedOwnerId: null },
			},
		);

		expect(claimed.status).toBe(200);
		const { ownerId, fencingToken, generation } = await claimed.json();
		const proof = { ownerId, fencingToken };
		const before = await db.select().from(s.agentEventInbox);
		const now = new Date();
		const expiresAt = new Date(now.getTime() + 1_000);
		await db
			.update(s.agentCapabilityGrant)
			.set({ expiresAt })
			.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
		s2.tailHook = () => {
			vi.setSystemTime(expiresAt);
		};

		const response = await call(
			"/inbox/ack",
			{ agent: alpha },
			{ method: "POST", body: { ...proof, generation, nextPosition: "2" } },
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "event_authority_unavailable" });
		expect(await db.select().from(s.agentEventInbox)).toEqual(before);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["claim", "renew", "release", "ack"] as const)(
		"rolls back %s when its grant expires while the inbox row is locked",
		async (action) => {
			await subscribe(alpha, { type: "gmail" });
			await published(gmail());

			const claimed = await call(
				"/inbox/owner",
				{ agent: alpha },
				{
					method: "POST",
					body: { ownerId: "60000000-0000-4000-8000-000000000001", context: "test", expectedOwnerId: null },
				},
			);

			expect(claimed.status).toBe(200);
			const { ownerId, fencingToken, generation } = await claimed.json();
			const proof = { ownerId, fencingToken };
			const before = await db.select().from(s.agentEventInbox);
			const now = new Date();
			const expiresAt = new Date(now.getTime() + 1_000);
			await db
				.update(s.agentCapabilityGrant)
				.set({ expiresAt })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(now);
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const blocker = db.transaction(async (tx) => {
				await tx.select().from(s.agentEventInbox).where(eq(s.agentEventInbox.agentId, alpha)).for("update");
				locked.resolve();
				await release.promise;
			});

			await locked.promise;

			const path =
				action === "claim"
					? "/owner"
					: action === "renew"
						? "/owner/check"
						: action === "release"
							? "/owner/release"
							: "/ack";

			const pending = call(
				`/inbox${path}`,
				{ agent: alpha },
				{
					method: "POST",
					body:
						action === "claim"
							? { ownerId: "60000000-0000-4000-8000-000000000001", context: "test", expectedOwnerId: null }
							: action === "ack"
								? { ...proof, generation, nextPosition: "2" }
								: proof,
				},
			);

			try {
				await vi.waitFor(
					async () => {
						const result = await db.execute(
							sql`SELECT count(*)::integer AS total FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND lower(query) LIKE '%agent_event_inbox%'`,
						);

						expect((result as unknown as { rows: { total: number }[] }).rows[0].total).toBe(1);
					},
					{ timeout: 2_000 },
				);
				vi.setSystemTime(expiresAt);
			} finally {
				release.resolve();
			}

			await blocker;
			const response = await pending;
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ error: "event_authority_unavailable" });
			expect(await db.select().from(s.agentEventInbox)).toEqual(before);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["claim", "renew", "ack"] as const)(
		"starts the full %s lease after an inbox lock wait",
		async (action) => {
			await subscribe(alpha, { type: "gmail" });
			await published(gmail());

			const claimed = await call(
				"/inbox/owner",
				{ agent: alpha },
				{
					method: "POST",
					body: { ownerId: "60000000-0000-4000-8000-000000000001", context: "test", expectedOwnerId: null },
				},
			);

			expect(claimed.status).toBe(200);
			const { ownerId, fencingToken, generation } = await claimed.json();
			const proof = { ownerId, fencingToken };
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const blocker = db.transaction(async (tx) => {
				await tx.select().from(s.agentEventInbox).where(eq(s.agentEventInbox.agentId, alpha)).for("update");
				locked.resolve();
				await release.promise;
			});

			await locked.promise;
			const path = action === "claim" ? "/owner" : action === "renew" ? "/owner/check" : "/ack";

			const pending = call(
				`/inbox${path}`,
				{ agent: alpha },
				{
					method: "POST",
					body:
						action === "claim"
							? { ownerId: "60000000-0000-4000-8000-000000000001", context: "test", expectedOwnerId: null }
							: action === "ack"
								? { ...proof, generation, nextPosition: "2" }
								: proof,
				},
			);

			try {
				await vi.waitFor(
					async () => {
						const result = await db.execute(
							sql`SELECT count(*)::integer AS total FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND lower(query) LIKE '%agent_event_inbox%'`,
						);

						expect((result as unknown as { rows: { total: number }[] }).rows[0].total).toBe(1);
					},
					{ timeout: 2_000 },
				);
				await new Promise((resolve) => setTimeout(resolve, 1_100));
			} finally {
				release.resolve();
			}

			await blocker;
			expect((await pending).status).toBe(200);

			const result = await db.execute(
				sql`SELECT extract(epoch FROM ("leaseExpiresAt" - clock_timestamp()))::float AS remaining FROM agent_event_inbox WHERE "agentId" = ${alpha}`,
			);

			expect((result as unknown as { rows: { remaining: number }[] }).rows[0].remaining).toBeGreaterThan(89.5);
		},
	);

	it("rejects unsubscribe by a retired runtime after its profile is rebound", async () => {
		await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, beta));
		const rule = await subscribe(alpha, { type: "gmail" });
		const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
		await db
			.update(s.agentProfile)
			.set({ agentAuthId: runtimeId(beta) })
			.where(eq(s.agentProfile.id, alpha));
		await expect(routing.unsubscribe(rule.id, { agent: snapshot })).rejects.toMatchObject({
			code: "event_authority_unavailable",
		});
		expect(await db.select().from(s.eventSubscription)).toHaveLength(1);
		// Owners can still remove their rules when the agent's runtime or capability has lapsed.
		await db.update(s.agentCapabilityGrant).set({ status: "revoked" });
		expect((await call(`/events/subscriptions/${rule.id}`, { user: owner }, { method: "DELETE" })).status).toBe(200);
	});

	it("rejects publication when account deletion removes the reservation before attempt journaling", async () => {
		await subscribe(alpha, { type: "gmail" });
		const original = attempts.journalDeliveryAttempt;
		vi.spyOn(attempts, "journalDeliveryAttempt").mockImplementationOnce(async (...args) => {
			await db.delete(s.user).where(eq(s.user.id, owner));

			return original(...args);
		});
		const appends = s2.appends;
		const response = await publish(gmail("account-deleted-before-journal"));

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "delivery_changed" });
		expect(s2.appends).toBe(appends);
		expect(await db.select().from(s.eventDeliveryAttempt)).toHaveLength(0);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"rejects unsubscribe if rebinding commits while it waits for the management lock",
		async () => {
			await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, beta));
			const rule = await subscribe(alpha, { type: "gmail" });
			const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const mutation = db.transaction(async (tx) => {
				await tx
					.select()
					.from(s.agentAuth)
					.where(eq(s.agentAuth.id, runtimeId(alpha)))
					.for("update");
				await tx
					.update(s.agentProfile)
					.set({ agentAuthId: runtimeId(beta) })
					.where(eq(s.agentProfile.id, alpha));
				locked.resolve();
				await release.promise;
			});

			await locked.promise;
			const pending = routing.unsubscribe(rule.id, { agent: snapshot });
			const outcome = expect(pending).rejects.toMatchObject({ code: "event_authority_unavailable" });
			await new Promise((resolve) => setTimeout(resolve, 50));
			release.resolve();
			await mutation;
			await outcome;
			expect(await db.select().from(s.eventSubscription)).toHaveLength(1);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"rolls unsubscribe back if its grant expires while DELETE waits for a rule lock",
		async () => {
			const rule = await subscribe(alpha, { type: "gmail" });
			const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
			const now = new Date();
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(now);
			const expiresAt = new Date(now.getTime() + 1_000);
			await db
				.update(s.agentCapabilityGrant)
				.set({ expiresAt })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const blocker = db.transaction(async (tx) => {
				await tx.select().from(s.eventSubscription).where(eq(s.eventSubscription.id, rule.id)).for("update");
				locked.resolve();
				await release.promise;
			});

			await locked.promise;
			const pending = routing.unsubscribe(rule.id, { agent: snapshot });
			const outcome = expect(pending).rejects.toMatchObject({ code: "event_authority_unavailable" });
			await new Promise((resolve) => setTimeout(resolve, 50));
			vi.setSystemTime(expiresAt);
			release.resolve();
			await blocker;
			await outcome;
			expect(await db.select().from(s.eventSubscription)).toHaveLength(1);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"serializes agent unsubscribe and publication authority locks without a deadlock",
		async () => {
			const rule = await subscribe(alpha, { type: "gmail" });
			const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const original = eventAuthority.lockEventAgent;
			vi.spyOn(eventAuthority, "lockEventAgent").mockImplementationOnce(async (...args) => {
				const authority = await original(...args);
				locked.resolve();
				await release.promise;

				return authority;
			});

			const deletion = routing.unsubscribe(rule.id, { agent: snapshot }).then(
				(value) => ({ value }),
				(error: unknown) => ({ error }),
			);

			await locked.promise;

			const publishing = publish(gmail("lock-order")).then(async (response) => ({
				status: response.status,
				body: await response.json(),
			}));

			try {
				await vi.waitFor(
					async () => {
						const result = await db.execute(sql`SELECT count(*)::integer AS total FROM pg_stat_activity
						WHERE datname = current_database() AND wait_event_type = 'Lock'
						AND lower(query) LIKE '%for share%'`);

						expect((result as unknown as { rows: { total: number }[] }).rows[0].total).toBe(1);
					},
					{ timeout: 2_000 },
				);
			} finally {
				release.resolve();
			}

			expect(await deletion).toEqual({ value: expect.objectContaining({ id: rule.id }) });
			expect(await publishing).toMatchObject({ status: 200, body: { deliveries: [], unevaluated: [] } });
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["unused", "in-doubt"])(
		"serializes an %s delivery retry with owned profile deletion without a deadlock",
		async (stage) => {
			await subscribe(alpha, { type: "gmail" });
			const event = gmail("deletion-race");

			if (stage === "unused")
				vi.spyOn(attempts, "journalDeliveryAttempt").mockRejectedValueOnce(new Error("before journaling"));
			else s2.loseAck = 1;
			expect((await publish(event)).status).toBe(500);
			expect(await db.select().from(s.eventDeliveryAttempt)).toHaveLength(stage === "unused" ? 0 : 1);
			expect(await db.select().from(s.eventDelivery)).toEqual([expect.objectContaining({ position: null })]);
			const appends = s2.appends;
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const deletion = db.transaction(async (tx) => {
				await lockOwnedAgent(tx, alpha, owner);
				locked.resolve();
				await release.promise;
				await tx.delete(s.agentProfile).where(eq(s.agentProfile.id, alpha));
			});

			await locked.promise;
			const retry = publish(event);

			try {
				await vi.waitFor(
					async () => {
						const result = await db.execute(sql`SELECT count(*)::integer AS total FROM pg_stat_activity
						WHERE datname = current_database() AND wait_event_type = 'Lock'
						AND lower(query) LIKE '%for share%'`);

						expect((result as unknown as { rows: { total: number }[] }).rows[0].total).toBe(1);
					},
					{ timeout: 2_000 },
				);
			} finally {
				release.resolve();
			}

			await deletion;
			expect((await retry).status).toBe(200);
			expect(s2.appends).toBe(appends);
			expect(await db.select().from(s.eventDelivery)).toHaveLength(0);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"holds the owner before delivery so account deletion waits before its cascades",
		async () => {
			await subscribe(alpha, { type: "gmail" });
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const original = publication.lockPublicationAgent;
			vi.spyOn(publication, "lockPublicationAgent").mockImplementationOnce(async (...args) => {
				await original(...args);
				locked.resolve();
				await release.promise;
			});
			const publishing = publish(gmail("account-deletion-race"));
			await locked.promise;
			const deletion = db.delete(s.user).where(eq(s.user.id, owner)).execute();

			try {
				await vi.waitFor(
					async () => {
						const result = await db.execute(sql`SELECT count(*)::integer AS total FROM pg_stat_activity
						WHERE datname = current_database() AND wait_event_type = 'Lock'
						AND lower(query) LIKE 'delete from "user"%'`);

						expect((result as unknown as { rows: { total: number }[] }).rows[0].total).toBe(1);
					},
					{ timeout: 2_000 },
				);
			} finally {
				release.resolve();
			}

			// Deletion can commit between reservation and append; either delivery or revocation wins.
			const response = await publishing;
			expect([200, 409]).toContain(response.status);
			await deletion;
			expect(await db.select().from(s.eventDelivery)).toHaveLength(0);
		},
	);

	it("charges a new instructed subscription to the profile's current organization", async () => {
		const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
		const organizationId = crypto.randomUUID();

		await db
			.insert(s.organization)
			.values({ id: organizationId, name: "Moved", slug: organizationId, createdAt: new Date() });
		await db.update(s.agentProfile).set({ organizationId }).where(eq(s.agentProfile.id, alpha));

		const access = vi.spyOn(ruleBilling, "outboundRuleAccess").mockResolvedValue({
			status: "upgrade_required",
			organizationId,
			requiredPlanIds: [],
		});

		await expect(
			routing.subscribe(snapshot!, { type: "gmail", key: null, instruction: "Only invoices" }),
		).rejects.toMatchObject({ code: "event_instruction_plan_required" });
		expect(access).toHaveBeenCalledWith({ userId: owner, organizationId });
		expect(await db.select().from(s.eventSubscription)).toEqual([]);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["kind", "binding"])(
		"rejects a subscribe whose %s changes while it waits for the management lock",
		async (change) => {
			const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const mutation = db.transaction(async (tx) => {
				await tx
					.select()
					.from(s.agentAuth)
					.where(eq(s.agentAuth.id, runtimeId(alpha)))
					.for("update");
				await tx
					.update(s.agentProfile)
					.set(change === "kind" ? { kind: "ephemeral" } : { agentAuthId: null })
					.where(eq(s.agentProfile.id, alpha));
				locked.resolve();
				await release.promise;
			});

			await locked.promise;
			const pending = routing.subscribe(snapshot, { type: "gmail", key: null, instruction: null });

			const outcome = expect(pending).rejects.toMatchObject({
				code: change === "kind" ? "persistent_agent_required" : "event_authority_unavailable",
			});

			await new Promise((resolve) => setTimeout(resolve, 50));
			release.resolve();
			await mutation;
			await outcome;
			expect(await db.select().from(s.eventSubscription)).toEqual([]);
		},
	);

	it("rejects a grant deadline reached during instruction billing", async () => {
		const now = new Date();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
		const expiresAt = new Date(now.getTime() + 1_000);

		await db
			.update(s.agentCapabilityGrant)
			.set({ expiresAt })
			.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
		vi.spyOn(ruleBilling, "outboundRuleAccess").mockImplementation(async () => {
			vi.setSystemTime(expiresAt);

			return { status: "included", organizationId: null, requiredPlanIds: [] };
		});
		const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
		await expect(
			routing.subscribe(snapshot, { type: "gmail", key: null, instruction: "Only invoices" }),
		).rejects.toMatchObject({ code: "event_authority_unavailable" });
		expect(await db.select().from(s.eventSubscription)).toEqual([]);
	});

	it("rechecks authority expiry after asynchronous inbox provisioning", async () => {
		const now = new Date();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
		const expiresAt = new Date(now.getTime() + 1_000);
		await db
			.update(s.agentCapabilityGrant)
			.set({ expiresAt })
			.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
		s2.provisionHook = () => {
			vi.setSystemTime(expiresAt);
		};

		const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));
		await expect(routing.subscribe(snapshot, { type: "gmail", key: null, instruction: null })).rejects.toMatchObject({
			code: "event_authority_unavailable",
		});
		expect(await db.select().from(s.eventSubscription)).toEqual([]);
		expect(await db.select().from(s.agentEventInbox)).toHaveLength(0);
		expect(s2.streams.size).toBe(1);
		expect(await db.select().from(s.eventInboxStream)).toHaveLength(1);
		await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
		expect(await processInboxStreamCleanups()).toBe(1);
		expect(s2.streams.size).toBe(0);
		expect(await db.select().from(s.eventInboxStream)).toHaveLength(0);
	});

	it.each(["runtime", "host", "grant"])(
		"revalidates %s authority even for an existing subscription",
		async (source) => {
			await subscribe(alpha, { type: "gmail" });
			const [snapshot] = await db.select().from(s.agentProfile).where(eq(s.agentProfile.id, alpha));

			if (source === "runtime")
				await db
					.update(s.agentAuth)
					.set({ status: "revoked" })
					.where(eq(s.agentAuth.id, runtimeId(alpha)));

			if (source === "host")
				await db.update(s.agentHost).set({ status: "revoked" }).where(eq(s.agentHost.id, "event-host"));

			if (source === "grant")
				await db
					.update(s.agentCapabilityGrant)
					.set({ constraints: '{"only":true}' })
					.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			await expect(
				routing.subscribe(snapshot, { type: "gmail", key: null, instruction: null }),
			).rejects.toMatchObject({ code: "event_authority_unavailable" });
		},
	);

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
		expect((await state(alpha)).tail).toBe("2");
	});

	it("never routes to another owner's agents", async () => {
		await subscribe(foreign, { type: "gmail" });
		const theirs = await subscribe(foreign, { type: "slack" });

		expect((await published(gmail())).deliveries).toEqual([]);
		expect((await publish(gmail("foreign-target"), theirs.id)).status).toBe(404);
		expect(s2.appends).toBe(0);
	});

	it("delivers straight to a targeted subscription without matching", async () => {
		const target = await subscribe(beta, { type: "calendar", instruction: "Only board meetings" });
		await subscribe(alpha, { type: "gmail" });

		const result = await published(gmail(), target.id);

		expect(result.deliveries).toMatchObject([{ agentId: beta, subscriptionId: target.id, status: "delivered" }]);
		expect(providerCalls).toHaveLength(0);

		const [delivery] = await db.select().from(s.eventDelivery);

		expect(delivery!.record.instruction).toBeNull();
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

		const records = [...s2.streams.values()][0]
			?.filter((record) => !record.headers.some(([key]) => key === ""))
			.map((record) => JSON.parse(record.body).deliveryId);

		expect(retried?.status).toBe("delivered");
		expect(records).toEqual([retried?.deliveryId, retried?.deliveryId]);
		expect((await published(gmail())).deliveries).toMatchObject([{ status: "duplicate" }]);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["plain", "instructed"])(
		"reselects an original %s alternative when the reservation's rule disappears before dispatch",
		async (kind) => {
			const first = await subscribe(alpha, { type: "gmail" });

			const alternative = await subscribe(alpha, {
				type: "gmail",
				key: "gmail-*",
				instruction: kind === "instructed" ? "Only invoices" : null,
			});

			const current = publication.currentSubscription;
			let checks = 0;
			let reservedId: string | undefined;
			vi.spyOn(publication, "currentSubscription").mockImplementation(async (tx, userId, decision, lock) => {
				if (lock && ++checks === 2) {
					const [reserved] = await tx.select().from(s.eventDelivery);
					reservedId = reserved.id;
					await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, first.id));
				}

				return current(tx, userId, decision, lock);
			});
			const result = await published(gmail());
			expect(result.deliveries).toEqual([
				{ agentId: alpha, subscriptionId: alternative.id, deliveryId: reservedId, status: "delivered" },
			]);
			expect(result.unevaluated).toEqual([]);
			expect(s2.appends).toBe(1);
		},
	);

	it("preserves a lost-ACK body after its rule is removed instead of selecting another match", async () => {
		const first = await subscribe(alpha, { type: "gmail" });
		await subscribe(alpha, { type: "gmail", key: "gmail-*" });
		s2.loseAck = 1;
		expect((await publish(gmail())).status).toBe(500);
		const [original] = await db.select().from(s.eventDelivery);
		const [proof] = await db.select().from(s.eventDeliveryAttempt);
		expect(proof.deliveryId).toBe(original.id);
		await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, first.id));
		expect((await published(gmail())).deliveries).toEqual([]);
		expect(await db.select().from(s.eventDelivery)).toEqual([original]);
		expect(await db.select().from(s.eventDeliveryAttempt)).toEqual([proof]);
		expect(s2.appends).toBe(1);
	});

	it("commits cancellation of an attempt aborted before dispatch", async () => {
		await subscribe(alpha, { type: "gmail" });
		const controller = new AbortController();
		const journal = attempts.journalDeliveryAttempt;
		vi.spyOn(attempts, "journalDeliveryAttempt").mockImplementation(async (id) => {
			const nonce = await journal(id);
			controller.abort(new Error("cancelled before dispatch"));

			return nonce;
		});
		await expect(routing.publishEvent(owner, { event: gmail() }, controller.signal)).rejects.toThrow(
			"cancelled before dispatch",
		);
		expect(await db.select().from(s.eventDeliveryAttempt)).toEqual([]);
		expect(s2.appends).toBe(0);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"cancels only its own nonce when another publisher has lost an append acknowledgment",
		async () => {
			const first = await subscribe(alpha, { type: "gmail" });
			await subscribe(alpha, { type: "gmail", key: "gmail-*" });
			const paused = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const journal = attempts.journalDeliveryAttempt;
			const nonces: string[] = [];
			vi.spyOn(attempts, "journalDeliveryAttempt").mockImplementation(async (id) => {
				const nonce = await journal(id);
				nonces.push(nonce);

				if (nonces.length === 1) {
					paused.resolve();
					await release.promise;
				}

				return nonce;
			});
			const pending = published(gmail());
			await paused.promise;
			s2.loseAck = 1;

			try {
				expect((await publish(gmail())).status).toBe(500);
				await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, first.id));
			} finally {
				release.resolve();
			}

			expect((await pending).deliveries).toEqual([]);
			expect((await db.select().from(s.eventDeliveryAttempt)).map((row) => row.id)).toEqual([nonces[1]]);
			expect((await db.select().from(s.eventDelivery))[0].subscriptionId).toBe(first.id);
			expect(s2.appends).toBe(1);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"appends the reseated locked body when an attempt FK waits behind reservation reselection",
		async () => {
			const first = await subscribe(alpha, { type: "gmail" });
			const replacement = await subscribe(alpha, { type: "gmail", key: "gmail-*" });
			const paused = Promise.withResolvers<void>();
			const resume = Promise.withResolvers<void>();
			const journal = attempts.journalDeliveryAttempt;
			let pausedOnce = false;
			vi.spyOn(attempts, "journalDeliveryAttempt").mockImplementation(async (id) => {
				if (!pausedOnce) {
					pausedOnce = true;
					paused.resolve();
					await resume.promise;
				}

				return journal(id);
			});
			const pending = published(gmail());
			await paused.promise;
			const [initial] = await db.select().from(s.eventDelivery);
			const locked = Promise.withResolvers<void>();
			const unlock = Promise.withResolvers<void>();

			const reselection = db.transaction(async (tx) => {
				await tx.select().from(s.eventDelivery).where(eq(s.eventDelivery.id, initial.id)).for("update");
				locked.resolve();
				await unlock.promise;
				await tx
					.update(s.eventDelivery)
					.set({
						subscriptionId: replacement.id,
						record: toJsonb({ ...initial.record, subscriptionId: replacement.id }),
					})
					.where(eq(s.eventDelivery.id, initial.id));
			});

			await locked.promise;
			resume.resolve();

			try {
				await new Promise((resolve) => setTimeout(resolve, 50));
				expect(await db.select().from(s.eventDeliveryAttempt)).toEqual([]);
			} finally {
				unlock.resolve();
			}

			await reselection;
			expect((await pending).deliveries).toEqual([
				{ agentId: alpha, subscriptionId: replacement.id, deliveryId: initial.id, status: "delivered" },
			]);

			const emitted = [...s2.streams.values()]
				.flat()
				.filter((record) => !record.headers.some(([key]) => key === ""));

			expect(JSON.parse(emitted[0].body)).toMatchObject({ deliveryId: initial.id, subscriptionId: replacement.id });
			expect(first.id).not.toBe(replacement.id);
		},
	);

	it("finishes an in-doubt delivery on retry even when its instruction no longer matches", async () => {
		const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		s2.loseAck = 1;

		expect((await publish(gmail())).status).toBe(500);

		routeOutcome = "does_not_match";
		const { deliveries } = await published(gmail());

		const records = [...s2.streams.values()][0]
			?.filter((record) => !record.headers.some(([key]) => key === ""))
			.map((record) => JSON.parse(record.body));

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
	it("prioritizes unvisited agents over a previous uncertain answer on retry", async () => {
		const first = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		const second = await subscribe(beta, { type: "gmail", instruction: "Only receipts" });

		vi.stubEnv("RATE_LIMIT_FORCE", "1");
		vi.stubEnv("RATE_LIMIT_OUTBOUND_RULE_OWNER", "1");
		vi.stubEnv("REDIS_URL", "");
		routeOutcome = "insufficient_context";
		expect((await published(gmail())).deliveries).toEqual([]);
		expect(Object.keys(providerCalls[0]!.questions)).toEqual([first.id]);
		resetRateLimitMemory();
		routeOutcome = "matches";
		const retry = await published(gmail());

		expect(Object.keys(providerCalls[1]!.questions)).toEqual([second.id]);
		expect(retry.deliveries).toMatchObject([{ agentId: beta, status: "delivered" }]);
		expect(retry.unevaluated).toEqual([{ subscriptionId: first.id, reason: "unavailable" }]);
		const [stored] = await db.select().from(s.eventPublication);

		expect(stored!.routing.map((decision) => decision.evaluationAttempts)).toEqual([1, 1]);
	});

	it("normalizes already stored routing snapshots without retry bookkeeping", async () => {
		await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		const captured = await publication.capturePublication(owner, { event: gmail() });

		await db
			.update(s.eventPublication)
			.set({ routing: toJsonb(captured.routing.map(({ evaluationAttempts: _attempts, ...legacy }) => legacy)) })
			.where(eq(s.eventPublication.id, captured.id));
		expect((await published(gmail())).deliveries).toHaveLength(1);
		const [stored] = await db.select().from(s.eventPublication);

		expect(stored!.routing[0]!.evaluationAttempts).toBe(1);
	});

	it("makes progress across rate-limit windows when instructed fan-out exceeds the owner budget", async () => {
		const first = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		const second = await subscribe(beta, { type: "gmail", instruction: "Only receipts" });

		vi.stubEnv("RATE_LIMIT_FORCE", "1");
		vi.stubEnv("RATE_LIMIT_OUTBOUND_RULE_OWNER", "1");
		vi.stubEnv("REDIS_URL", "");
		const result = await published(gmail());

		expect(result.deliveries).toMatchObject([{ agentId: alpha, subscriptionId: first.id, status: "delivered" }]);
		expect(result.unevaluated).toEqual([{ subscriptionId: second.id, reason: "unavailable" }]);
		expect(providerCalls).toHaveLength(1);
		expect(Object.keys(providerCalls[0]!.questions)).toEqual([first.id]);
		// Begin the next limiter window without delaying the test for a minute.
		resetRateLimitMemory();
		const retry = await published(gmail());

		expect(retry.deliveries).toMatchObject([
			{ agentId: alpha, subscriptionId: first.id, status: "duplicate" },
			{ agentId: beta, subscriptionId: second.id, status: "delivered" },
		]);
		expect(retry.unevaluated).toEqual([]);
		expect(providerCalls).toHaveLength(2);
		expect(Object.keys(providerCalls[1]!.questions)).toEqual([second.id]);
		expect(s2.appends).toBe(2);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["plain", "instructed", "plain_then_instructed"])(
		"selects another matching %s rule when the first is removed before delivery reservation",
		async (kind) => {
			const first = await subscribe(alpha, {
				type: "gmail",
				instruction: kind === "instructed" ? "Only invoices" : null,
			});

			const second = await subscribe(alpha, {
				type: "gmail",
				key: "gmail-*",
				instruction: kind !== "plain" ? "Only receipts" : null,
			});

			const current = publication.currentSubscription;
			let removed = false;

			vi.spyOn(publication, "currentSubscription").mockImplementation(async (tx, ownerId, decision, lock) => {
				if (lock && !removed && decision.subscriptionId === first.id) {
					await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, first.id));
					removed = true;
				}

				return current(tx, ownerId, decision, lock);
			});
			const result = await published(gmail());

			expect(removed).toBe(true);
			expect(result.deliveries).toMatchObject([{ agentId: alpha, subscriptionId: second.id, status: "delivered" }]);
			expect((await published(gmail())).deliveries).toMatchObject([
				{ deliveryId: result.deliveries[0]!.deliveryId, subscriptionId: second.id, status: "duplicate" },
			]);
			expect(s2.appends).toBe(1);
		},
	);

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

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"uses an instructed fallback when another agent's provider wait outlives its plain rule",
		async () => {
			const plain = await subscribe(alpha, { type: "gmail" });
			const fallback = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			const other = await subscribe(beta, { type: "gmail", instruction: "Only receipts" });

			providerHook = async () => {
				await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, plain.id));
			};

			const result = await published(gmail());

			expect(result.deliveries).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ agentId: alpha, subscriptionId: fallback.id, status: "delivered" }),
					expect.objectContaining({ agentId: beta, subscriptionId: other.id, status: "delivered" }),
				]),
			);
			expect(providerCalls.map(({ questions }) => Object.keys(questions))).toEqual([[other.id], [fallback.id]]);
			expect(result.unevaluated).toEqual([]);
			expect(s2.appends).toBe(2);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"reports an unvisited alternative when authority flaps across the bounded second routing pass",
		async () => {
			const alphaPlain = await subscribe(alpha, { type: "gmail" });
			const alphaFallback = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			const betaPlain = await subscribe(beta, { type: "gmail" });
			const betaFallback = await subscribe(beta, { type: "gmail", instruction: "Only receipts" });
			const current = publication.currentSubscription;
			let flapped = false;

			vi.spyOn(publication, "currentSubscription").mockImplementation(async (tx, ownerId, decision, lock) => {
				if (lock && !flapped && decision.subscriptionId === alphaPlain.id) {
					flapped = true;
					await db
						.update(s.agentCapabilityGrant)
						.set({ status: "revoked" })
						.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
					const denied = await current(tx, ownerId, decision, lock);

					await db
						.update(s.agentCapabilityGrant)
						.set({ status: "active" })
						.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));

					return denied;
				}

				if (lock && decision.subscriptionId === betaPlain.id)
					await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, betaPlain.id));

				return current(tx, ownerId, decision, lock);
			});
			providerHook = async () => {
				await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, alphaPlain.id));
			};

			const result = await published(gmail());

			expect(result.deliveries).toMatchObject([{ agentId: beta, subscriptionId: betaFallback.id }]);
			expect(result.unevaluated).toEqual([{ subscriptionId: alphaFallback.id, reason: "unavailable" }]);
			expect(providerCalls).toHaveLength(1);
			expect((await published(gmail())).deliveries).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ agentId: alpha, subscriptionId: alphaFallback.id, status: "delivered" }),
				]),
			);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"reports a matched fallback denied in the second delivery pass and retries its stored decision",
		async () => {
			const plain = await subscribe(alpha, { type: "gmail" });
			const fallback = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			const current = publication.currentSubscription;
			let removed = false;
			let revoked = false;
			vi.spyOn(publication, "currentSubscription").mockImplementation(async (tx, ownerId, decision, lock) => {
				if (lock && !removed && decision.subscriptionId === plain.id) {
					removed = true;
					await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, plain.id));
				}

				if (lock && !revoked && decision.subscriptionId === fallback.id) {
					revoked = true;
					await db
						.update(s.agentCapabilityGrant)
						.set({ status: "revoked" })
						.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
				}

				return current(tx, ownerId, decision, lock);
			});
			const result = await published(gmail());
			expect(removed && revoked).toBe(true);
			expect(result.deliveries).toEqual([]);
			expect(result.unevaluated).toEqual([{ subscriptionId: fallback.id, reason: "unavailable" }]);
			expect(providerCalls).toHaveLength(1);
			await db
				.update(s.agentCapabilityGrant)
				.set({ status: "active" })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			expect((await published(gmail())).deliveries).toMatchObject([
				{ subscriptionId: fallback.id, status: "delivered" },
			]);
			expect(providerCalls).toHaveLength(1);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"reports removed second-pass matches until another original fallback can be retried",
		async () => {
			const plain = await subscribe(alpha, { type: "gmail" });
			const fallback = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			const remaining = await subscribe(alpha, { type: "gmail", key: "gmail-*", instruction: "Only receipts" });
			const current = publication.currentSubscription;
			const removed = new Set<string>();
			vi.spyOn(publication, "currentSubscription").mockImplementation(async (tx, ownerId, decision, lock) => {
				if (lock && decision.subscriptionId !== remaining.id && !removed.has(decision.subscriptionId)) {
					removed.add(decision.subscriptionId);
					await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, decision.subscriptionId));
				}

				return current(tx, ownerId, decision, lock);
			});
			const fetchProvider = globalThis.fetch;
			let firstEvaluation = true;
			vi.stubGlobal("fetch", async (url: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
				const response = await fetchProvider(url, init);

				if (!firstEvaluation) return response;
				firstEvaluation = false;
				const body = (await response.json()) as { answers: Record<string, unknown> };
				body.answers[remaining.id] = {
					type: "choice",
					choice: "insufficient_context",
					confidence: 0.95,
					probabilities: { matches: 0.01, does_not_match: 0.01, insufficient_context: 0.98 },
				};

				return Response.json(body);
			});
			const result = await published(gmail());
			expect(result.deliveries).toEqual([]);
			expect(result.unevaluated).toEqual(
				expect.arrayContaining([
					{ subscriptionId: fallback.id, reason: "unavailable" },
					{ subscriptionId: remaining.id, reason: "uncertain" },
				]),
			);
			const later = await subscribe(alpha, { type: "gmail", instruction: "A later rule" });
			expect((await published(gmail())).deliveries).toMatchObject([
				{ subscriptionId: remaining.id, status: "delivered" },
			]);
			expect(providerCalls).toHaveLength(2);
			expect(Object.keys(providerCalls[1]!.questions)).toEqual([remaining.id]);
			expect(Object.keys(providerCalls[1]!.questions)).not.toContain(later.id);
			expect(removed.has(plain.id)).toBe(true);
		},
	);

	it("does not request retries for undecided alternatives once their agent receives the event", async () => {
		await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		const undecided = await subscribe(alpha, { type: "gmail", instruction: "Only receipts" });
		const fetchProvider = globalThis.fetch;

		vi.stubGlobal("fetch", async (url: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
			const response = await fetchProvider(url, init);
			const body = (await response.json()) as { answers: Record<string, unknown> };

			body.answers[undecided.id] = {
				type: "choice",
				choice: "insufficient_context",
				confidence: 0.95,
				probabilities: { matches: 0.01, does_not_match: 0.01, insufficient_context: 0.98 },
			};

			return Response.json(body);
		});

		const result = await published(gmail());

		expect(result.deliveries).toHaveLength(1);
		expect(result.unevaluated).toEqual([]);
		expect((await published(gmail())).unevaluated).toEqual([]);
		await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, result.deliveries[0].subscriptionId));
		expect((await published(gmail())).unevaluated).toEqual([]);
		expect(providerCalls).toHaveLength(1);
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

describe("durable publication retries", () => {
	it("preserves terminal non-matches and excludes subscriptions created after admission", async () => {
		await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		routeOutcome = "does_not_match";
		expect((await published(gmail())).deliveries).toEqual([]);

		await subscribe(beta, { type: "gmail" });
		routeOutcome = "matches";
		expect((await published(gmail())).deliveries).toEqual([]);
		expect(providerCalls).toHaveLength(1);
		expect(s2.appends).toBe(0);
	});

	it("freezes an empty candidate set without blocking a later event identity", async () => {
		expect((await published(gmail())).deliveries).toEqual([]);
		await subscribe(alpha, { type: "gmail" });
		expect((await published(gmail())).deliveries).toEqual([]);
		expect((await published(gmail("new-event"))).deliveries).toMatchObject([{ agentId: alpha }]);
	});

	it("rejects changed retry content and retains the exact body after a lost append acknowledgment", async () => {
		await subscribe(alpha, { type: "gmail" });
		s2.loseAck = 1;
		expect((await publish(gmail())).status).toBe(500);

		for (const changed of [
			{ ...gmail(), key: "changed-key" },
			{ ...gmail(), payload: { from: "changed@example.test", subject: "new body" } },
			{ ...gmail(), occurredAt: "2026-09-30T00:00:00Z" },
		]) {
			const response = await publish(changed);
			expect(response.status).toBe(409);
			expect(await response.json()).toEqual({ error: "event_identity_conflict" });
		}

		expect(s2.appends).toBe(1);
		await published(gmail());

		const records = [...s2.streams.values()][0]
			?.filter((record) => !record.headers.some(([key]) => key === ""))
			.map((record) => JSON.parse(record.body));

		expect(records).toHaveLength(2);
		expect(records?.[1]).toEqual(records?.[0]);
	});

	it("accepts an identical JSON payload with different object key order", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail());
		expect(
			(await published({ ...gmail(), payload: { subject: "Hi", from: "a@example.test" } })).deliveries,
		).toMatchObject([{ status: "duplicate" }]);
		expect(s2.appends).toBe(1);
	});

	it("binds the first target to the event identity", async () => {
		const first = await subscribe(alpha, { type: "gmail" });
		const other = await subscribe(beta, { type: "gmail" });
		await published(gmail(), first.id);
		expect((await publish(gmail(), other.id)).status).toBe(409);
		expect(s2.appends).toBe(1);
	});

	it.each(["revoked", "expired"])("does not enqueue normal or targeted events for a %s capability", async (state) => {
		const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		await db
			.update(s.agentCapabilityGrant)
			.set(state === "revoked" ? { status: "revoked" } : { expiresAt: new Date(Date.now() - 1_000) })
			.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
		expect((await published(gmail())).deliveries).toEqual([]);
		expect((await published(gmail("targeted"), rule.id)).deliveries).toEqual([]);
		expect(providerCalls).toHaveLength(0);
		expect(s2.appends).toBe(0);
	});

	it("does not resume an in-doubt append after its subscription is removed", async () => {
		const rule = await subscribe(alpha, { type: "gmail" });
		s2.loseAck = 1;
		expect((await publish(gmail())).status).toBe(500);
		await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, rule.id));
		expect((await published(gmail())).deliveries).toEqual([]);
		expect(s2.appends).toBe(1);
	});

	it("charges instruction evaluations to independent owner budgets", async () => {
		const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		await subscribe(foreign, { type: "gmail", instruction: "Only invoices" });
		vi.stubEnv("RATE_LIMIT_FORCE", "1");
		vi.stubEnv("RATE_LIMIT_OUTBOUND_RULE_OWNER", "1");
		vi.stubEnv("REDIS_URL", "");
		await published(gmail("first"));
		expect((await published(gmail("second"))).unevaluated).toEqual([
			{ subscriptionId: rule.id, reason: "unavailable" },
		]);
		expect((await publish(gmail("other-owner"), undefined, { user: stranger })).status).toBe(200);
		expect(providerCalls).toHaveLength(2);
		expect(s2.appends).toBe(2);
	});

	it("preserves a terminal match while billing is unavailable instead of reclassifying it", async () => {
		await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
		s2.loseAck = 1;
		expect((await publish(gmail())).status).toBe(500);

		const billing = vi.spyOn(ruleBilling, "outboundRuleAccess").mockResolvedValue({
			status: "upgrade_required",
			organizationId: null,
			requiredPlanIds: [],
		});

		expect((await published(gmail())).unevaluated).toHaveLength(1);
		expect(s2.appends).toBe(1);
		billing.mockRestore();
		routeOutcome = "does_not_match";
		expect((await published(gmail())).deliveries).toMatchObject([{ status: "delivered" }]);
		expect(providerCalls).toHaveLength(1);
	});

	it("prunes expired publications and delivery bodies while preserving the active deduplication window", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("expired"));
		await published(gmail("current"));
		await db
			.update(s.eventPublication)
			.set({ expiresAt: new Date(Date.now() - 1_000) })
			.where(eq(s.eventPublication.eventId, "expired"));
		expect((await publish(gmail("expired"))).status).toBe(409);
		expect(await pruneEventPublications()).toBe(1);
		expect((await db.query.eventPublication.findMany()).map((row) => row.eventId)).toEqual(["current"]);
		expect((await db.query.eventDelivery.findMany()).map((row) => row.record.event.id)).toEqual(["current"]);
		expect((await published(gmail("current"))).deliveries).toMatchObject([{ status: "duplicate" }]);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"rechecks a grant revoked during model evaluation on an independent connection",
		async () => {
			await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			providerHook = async () => {
				await db
					.update(s.agentCapabilityGrant)
					.set({ status: "revoked" })
					.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			};

			expect((await published(gmail())).deliveries).toEqual([]);
			expect(s2.appends).toBe(0);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"binds final billing approval to the organization locked for append",
		async () => {
			const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			const oldOrganization = crypto.randomUUID();
			const newOrganization = crypto.randomUUID();
			await db.insert(s.organization).values(
				[oldOrganization, newOrganization].map((id) => ({
					id,
					name: id,
					slug: id,
					createdAt: new Date(),
				})),
			);
			await db.update(s.agentProfile).set({ organizationId: oldOrganization }).where(eq(s.agentProfile.id, alpha));
			const scopes: Array<string | null> = [];
			vi.spyOn(ruleBilling, "outboundRuleAccess").mockImplementation(async (scope) => {
				scopes.push(scope.organizationId);

				if (scopes.length === 2)
					await db
						.update(s.agentProfile)
						.set({ organizationId: newOrganization })
						.where(eq(s.agentProfile.id, alpha));

				return {
					status: scope.organizationId === oldOrganization ? "included" : "upgrade_required",
					organizationId: scope.organizationId,
					requiredPlanIds: [],
				};
			});
			const result = await published(gmail());
			expect(scopes).toEqual([oldOrganization, oldOrganization, newOrganization, newOrganization]);
			expect(result.deliveries).toEqual([]);
			expect(result.unevaluated).toEqual([{ subscriptionId: rule.id, reason: "unavailable" }]);
			expect(s2.appends).toBe(0);
			routeOutcome = "does_not_match";
			expect((await published(gmail())).deliveries).toEqual([]);
			expect(scopes.slice(4)).toEqual([newOrganization, newOrganization]);
			expect(providerCalls).toHaveLength(1);
			expect(s2.appends).toBe(0);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL).each(["removed", "rebound", "runtime_revoked"])(
		"does not append after an independent connection changes the subscription authority to %s",
		async (change) => {
			const rule = await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			let changed = false;
			providerHook = async () => {
				if (change === "removed") await db.delete(s.eventSubscription).where(eq(s.eventSubscription.id, rule.id));
				else if (change === "rebound") {
					await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, beta));
					await db
						.update(s.agentProfile)
						.set({ agentAuthId: runtimeId(beta) })
						.where(eq(s.agentProfile.id, alpha));
				} else {
					const [runtime] = await db
						.update(s.agentAuth)
						.set({ status: "revoked" })
						.where(eq(s.agentAuth.id, runtimeId(alpha)))
						.returning();

					expect(runtime?.status).toBe("revoked");
				}

				changed = true;
			};

			const result = await published(gmail());
			expect(changed).toBe(true);
			expect(providerCalls).toHaveLength(1);
			expect(result.deliveries).toEqual([]);
			expect(s2.appends).toBe(0);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"rechecks a grant expiry crossed while the joined authority lock waits",
		async () => {
			await subscribe(alpha, { type: "gmail" });
			const captured = await publication.capturePublication(owner, { event: gmail() });
			const now = new Date();
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(now);
			const expiresAt = new Date(now.getTime() + 1_000);

			await db
				.update(s.agentCapabilityGrant)
				.set({ expiresAt })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)));
			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();

			const mutation = db.transaction(async (tx) => {
				await tx
					.select()
					.from(s.agentCapabilityGrant)
					.where(eq(s.agentCapabilityGrant.agentId, runtimeId(alpha)))
					.for("update");
				locked.resolve();
				await release.promise;
			});

			await locked.promise;
			const pending = db.transaction((tx) => publication.currentSubscription(tx, owner, captured.routing[0], true));

			try {
				await new Promise((resolve) => setTimeout(resolve, 50));
				vi.setSystemTime(expiresAt);
			} finally {
				release.resolve();
			}

			await mutation;
			expect(await pending).toBeUndefined();
			expect(s2.appends).toBe(0);
		},
	);

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"serializes duplicate publishes before model and append effects",
		async () => {
			await subscribe(alpha, { type: "gmail", instruction: "Only invoices" });
			const evaluating = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			providerHook = async () => {
				evaluating.resolve();
				await release.promise;
			};

			const first = published(gmail());
			await evaluating.promise;
			const retry = published(gmail());
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(providerCalls).toHaveLength(1);
			release.resolve();
			const results = await Promise.all([first, retry]);
			expect(results.map((result) => result.deliveries[0]?.deliveryId)).toEqual([
				results[0].deliveries[0]?.deliveryId,
				results[0].deliveries[0]?.deliveryId,
			]);
			expect(providerCalls).toHaveLength(1);
			expect(s2.appends).toBe(1);
		},
	);
});

describe("inbox generation cleanup", () => {
	it.each(["create", "fence"])(
		"cleans an uncertain %s without touching a successful retry's generation",
		async (phase) => {
			if (phase === "create") s2.loseCreateAck = true;
			else s2.loseAck = 1;

			const response = await call(
				"/inbox/subscriptions",
				{ agent: alpha },
				{
					method: "POST",
					body: { type: "gmail", key: null, instruction: null },
				},
			);

			expect(response.status).toBe(500);
			expect(await db.select().from(s.agentEventInbox)).toHaveLength(0);
			const orphan = [...s2.streams.keys()][0];
			expect(orphan).toBeDefined();
			expect(await db.select().from(s.eventInboxStream)).toHaveLength(1);
			s2.loseCreateAck = false;
			await subscribe(alpha, { type: "gmail" });
			const active = await state(alpha);
			const activeName = `agents/${alpha}/events/${active.generation}`;
			await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
			expect(await processInboxStreamCleanups()).toBe(2);
			expect(s2.deleted).toEqual([orphan]);
			expect([...s2.streams.keys()]).toEqual([activeName]);
			expect(await db.select().from(s.eventInboxStream)).toEqual([
				expect.objectContaining({ generation: active.generation, attempts: 0 }),
			]);
			expect(await processInboxStreamCleanups()).toBe(0);
			await published(gmail());
			expect((await state(alpha)).generation).toBe(active.generation);
		},
	);

	it("cleans a rotation that rolls back after its fence append loses the ACK", async () => {
		await subscribe(alpha, { type: "gmail" });
		const old = await state(alpha);
		s2.streams.delete(`agents/${alpha}/events/${old.generation}`);
		s2.loseAck = 1;
		expect((await publish(gmail())).status).toBe(500);
		const [current] = await db.select().from(s.agentEventInbox);
		expect(current.generation).toBe(old.generation);
		const abandoned = [...s2.streams.keys()][0];
		expect(abandoned).not.toBe(`agents/${alpha}/events/${old.generation}`);
		expect(await db.select().from(s.eventInboxStream)).toHaveLength(2);
		await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
		expect(await processInboxStreamCleanups()).toBe(2);
		expect(s2.deleted).toEqual([abandoned]);
		expect(s2.streams.size).toBe(0);
		await published(gmail());
		expect((await state(alpha)).generation).not.toBe(old.generation);
	});

	it("cleans a retired generation and discards intents that never invoked storage", async () => {
		await subscribe(alpha, { type: "gmail" });
		const old = await state(alpha);
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("before-rotation"));
		expect(await db.select().from(s.eventInboxStream)).toHaveLength(1);
		s2.fences.delete(`agents/${alpha}/events/${old.generation}`);
		await published(gmail("after-rotation"));
		const active = await state(alpha);
		expect(active.generation).not.toBe(old.generation);
		expect(await db.select().from(s.eventInboxStream)).toHaveLength(2);
		await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
		expect(await processInboxStreamCleanups()).toBe(2);
		expect(s2.deleted).toEqual([`agents/${alpha}/events/${old.generation}`]);
		expect(s2.streams.has(`agents/${alpha}/events/${active.generation}`)).toBe(true);
	});

	it("fails before storage creation if a worker has already cleaned its intent", async () => {
		await expect(
			withPreparedInboxStreams(alpha, 1, async ([prepared]) => {
				await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
				expect(await processInboxStreamCleanups()).toBe(1);

				return db.transaction((tx) => ensureInbox(alpha, tx, prepared));
			}),
		).rejects.toMatchObject({ code: "inbox_provision_unavailable" });
		expect(s2.streams.size).toBe(0);
		expect(await db.select().from(s.agentEventInbox)).toHaveLength(0);
	});

	it.skipIf(!process.env.YELLO_EVENTS_TEST_DATABASE_URL)(
		"skips an active creator even when its intent becomes due",
		async () => {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			vi.useFakeTimers({ toFake: ["Date"] });
			s2.provisionHook = async () => {
				vi.setSystemTime(new Date(Date.now() + 31_000));
				entered.resolve();
				await release.promise;
			};

			const creation = subscribe(alpha, { type: "gmail" });
			await entered.promise;
			expect(await processInboxStreamCleanups()).toBe(0);
			expect(s2.deleted).toEqual([]);
			release.resolve();
			await creation;
			expect(await processInboxStreamCleanups()).toBe(1);
			expect(s2.deleted).toEqual([]);
			expect(s2.streams.size).toBe(1);
		},
	);

	it("retains an abandoned generation across provider failure and retries later", async () => {
		s2.loseAck = 1;
		await call(
			"/inbox/subscriptions",
			{ agent: alpha },
			{
				method: "POST",
				body: { type: "gmail", key: null, instruction: null },
			},
		);
		await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
		s2.deleteHook = async () => {
			throw new Error("provider unavailable");
		};

		expect(await processInboxStreamCleanups()).toBe(1);
		const [job] = await db.select().from(s.eventInboxStream);
		expect(job.attempts).toBe(1);
		expect(job.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
		expect(s2.streams.size).toBe(1);
		expect(await processInboxStreamCleanups()).toBe(0);
		s2.deleteHook = undefined;
		await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
		expect(await processInboxStreamCleanups()).toBe(1);
		expect(s2.streams.size).toBe(0);
		expect(await db.select().from(s.eventInboxStream)).toHaveLength(0);
	});

	it("retains a generation's cleanup job when shutdown interrupts deletion", async () => {
		s2.loseAck = 1;
		await call(
			"/inbox/subscriptions",
			{ agent: alpha },
			{
				method: "POST",
				body: { type: "gmail", key: null, instruction: null },
			},
		);
		await db.update(s.eventInboxStream).set({ nextAttemptAt: new Date(0) });
		const controller = new AbortController();
		const entered = Promise.withResolvers<void>();
		s2.deleteHook = async (signal) => {
			entered.resolve();
			await new Promise<void>((_resolve, reject) =>
				signal!.addEventListener("abort", () => reject(new Error("shutdown")), { once: true }),
			);
		};

		const pending = processInboxStreamCleanups(controller.signal);
		const outcome = expect(pending).rejects.toThrow("shutdown");
		await entered.promise;
		controller.abort();
		await outcome;
		expect(await db.select().from(s.eventInboxStream)).toEqual([expect.objectContaining({ attempts: 0 })]);
		expect(s2.streams.size).toBe(1);
	});
});

describe("event inbox", () => {
	it("restores retention when deletion races with initial fence provisioning", async () => {
		s2.resetBeforeAppend = true;
		await subscribe(alpha, { type: "gmail" });
		const current = await state(alpha);
		expect(current).toMatchObject({ tail: "1", ackPosition: "1" });
		expect(s2.configs.get(`agents/${alpha}/events/${current.generation}`)).toEqual({
			retentionPolicy: { ageSecs: 10 * 24 * 60 * 60 },
		});
		await published(gmail());
		expect((await state(alpha)).generation).toBe(current.generation);
	});

	it("does not expose a generation when its initial fence acknowledgment is uncertain", async () => {
		s2.loseAck = 1;

		const response = await call(
			"/inbox/subscriptions",
			{ agent: alpha },
			{
				method: "POST",
				body: { type: "gmail", key: null, instruction: null },
			},
		);

		expect(response.status).toBe(500);
		expect(await db.query.agentEventInbox.findFirst({ where: { agentId: { eq: alpha } } })).toBeUndefined();
		expect(await db.query.eventSubscription.findMany()).toEqual([]);
		await subscribe(alpha, { type: "gmail" });
		await published(gmail());
		expect(s2.appends).toBe(1);
	});

	it("rotates an unacknowledged inbox reset before its tail is inspected", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		const original = await state(alpha);
		const name = `agents/${alpha}/events/${original.generation}`;
		s2.streams.set(name, []);
		s2.fences.delete(name);
		await published(gmail("two"));
		expect((await state(alpha)).generation).not.toBe(original.generation);
	});

	it("fences a recreated stream even when its replacement tail has the same length", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		const original = await state(alpha);
		const name = `agents/${alpha}/events/${original.generation}`;
		s2.fences.delete(name);
		await published(gmail("two"));
		expect((await state(alpha)).generation).not.toBe(original.generation);
	});

	it("rotates an empty inbox deleted during its first event append and preserves retention", async () => {
		await subscribe(alpha, { type: "gmail" });
		const original = await state(alpha);
		s2.resetBeforeAppend = true;
		await published(gmail());
		const current = await state(alpha);
		expect(current.generation).not.toBe(original.generation);
		expect(s2.configs.get(`agents/${alpha}/events/${current.generation}`)).toEqual({
			retentionPolicy: { ageSecs: 10 * 24 * 60 * 60 },
		});
	});

	it("preserves the generation when an SDK conditional retry follows a successful append with a lost ACK", async () => {
		await subscribe(alpha, { type: "gmail" });
		const original = await state(alpha);
		s2.loseAck = 1;
		s2.loseAckStatus = 412;
		expect((await publish(gmail())).status).toBe(503);
		expect((await state(alpha)).generation).toBe(original.generation);
		await published(gmail());
		expect((await state(alpha)).generation).toBe(original.generation);
		expect(s2.appends).toBe(2);
	});

	it("rotates a missing stream and fences the previous owner before delivering again", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		const original = await state(alpha);

		const claimed = (await (
			await call(
				"/inbox/owner",
				{ agent: alpha },
				{
					method: "POST",
					body: { ownerId: crypto.randomUUID(), context: "ctx", expectedOwnerId: null },
				},
			)
		).json()) as { ownerId: string; fencingToken: string };

		const proof = { ownerId: claimed.ownerId, fencingToken: claimed.fencingToken };

		const ack = await call(
			"/inbox/ack",
			{ agent: alpha },
			{
				method: "POST",
				body: { ...proof, generation: original.generation, nextPosition: "2" },
			},
		);

		expect(ack.status).toBe(200);
		s2.streams.delete(`agents/${alpha}/events/${original.generation}`);
		await published(gmail("two"));
		const current = await state(alpha);
		expect(current).toMatchObject({ tail: "2", ackPosition: "1", owner: null });
		expect(current.generation).not.toBe(original.generation);
		expect(s2.configs.get(`agents/${alpha}/events/${current.generation}`)).toEqual({
			retentionPolicy: { ageSecs: 10 * 24 * 60 * 60 },
		});
		expect((await call("/inbox/owner/check", { agent: alpha }, { method: "POST", body: proof })).status).toBe(403);
	});

	it("rotates a stream reset between checking its tail and the conditional append", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		const original = await state(alpha);
		s2.resetBeforeAppend = true;
		await published(gmail("two"));
		const current = await state(alpha);
		expect(current.generation).not.toBe(original.generation);
		expect(current).toMatchObject({ tail: "2", ackPosition: "1" });
		expect(
			s2.streams
				.get(`agents/${alpha}/events/${current.generation}`)
				?.filter((entry) => !entry.headers.some(([key]) => key === ""))
				?.map((entry) => JSON.parse(entry.body).event.id),
		).toEqual(["two"]);
	});

	it("returns the current acknowledgment cursor atomically with the ownership claim", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		await db.update(s.agentEventInbox).set({ ackPosition: 2 }).where(eq(s.agentEventInbox.agentId, alpha));

		const response = await call(
			"/inbox/owner",
			{ agent: alpha },
			{
				method: "POST",
				body: { ownerId: crypto.randomUUID(), context: "ctx", expectedOwnerId: null },
			},
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ ackPosition: "2" });
	});

	it("streams deliveries from a position and advances a fenced, monotonic ack cursor", async () => {
		await subscribe(alpha, { type: "gmail" });
		await published(gmail("one"));
		await published(gmail("two"));

		const inboxState = await state(alpha);
		expect(inboxState).toMatchObject({ tail: "3", ackPosition: "1", owner: null });

		const claimed = await call(
			"/inbox/owner",
			{ agent: alpha },
			{ method: "POST", body: { ownerId: crypto.randomUUID(), context: "claude:abc", expectedOwnerId: null } },
		);

		expect(claimed.status).toBe(200);
		const owner = (await claimed.json()) as { ownerId: string; fencingToken: string; generation: string };

		const stream = await call(`/inbox/stream?generation=${inboxState.generation}&position=2`, { agent: alpha });
		const frames = (await stream.text()).split("\n").filter((line) => line.startsWith("data:"));
		expect(frames.map((line) => InboxEntry.parse(JSON.parse(line.slice(5))))).toMatchObject([
			{ position: "2", record: { type: "event.delivery", agentId: alpha, event: { id: "two" }, instruction: null } },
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

		expect(await (await ack("3")).json()).toEqual({ ackPosition: "3" });
		expect(await (await ack("2")).json()).toEqual({ ackPosition: "3" });
		expect((await state(alpha)).ackPosition).toBe("3");
		expect((await ack("4")).status).toBe(409);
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
