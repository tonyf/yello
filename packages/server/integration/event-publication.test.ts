import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const userId = crypto.randomUUID();

describe("event publication through the deployed Bun SQL adapter", () => {
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");
	let capture: (typeof import("../src/features/events/publication"))["capturePublication"];
	let publish: (typeof import("../src/features/events/router"))["publishEvent"];

	const event = {
		id: "adapter-event",
		type: "gmail",
		key: "gmail-1",
		payload: { text: '雪 🧪 "quoted"\\\n', nested: [null, { yes: true }] },
	};

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ capturePublication: capture } = await import("../src/features/events/publication"));
		({ publishEvent: publish } = await import("../src/features/events/router"));
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Event adapter test",
			email: `${userId}@example.test`,
			createdAt: now,
			updatedAt: now,
		});
	});

	afterAll(async () => {
		if (db) await db.delete(schema.user).where(eq(schema.user.id, userId));
		await dbPool?.close();
	});

	test("preserves object input and empty candidate arrays through insert and exact retries", async () => {
		const first = await capture(userId, { event });

		expect(first.input).toEqual({ event, subscriptionId: null });
		expect(first.routing).toEqual([]);
		expect((await capture(userId, { event })).id).toBe(first.id);

		const [kind] = await db
			.select({
				input: sql<string>`jsonb_typeof(${schema.eventPublication.input})`,
				routing: sql<string>`jsonb_typeof(${schema.eventPublication.routing})`,
			})
			.from(schema.eventPublication)
			.where(eq(schema.eventPublication.id, first.id));

		expect(kind).toEqual({ input: "object", routing: "array" });
	});

	test("rejects altered event content rather than replacing the stored input", async () => {
		await expect(capture(userId, { event: { ...event, payload: { changed: true } } })).rejects.toMatchObject({
			code: "event_identity_conflict",
		});
	});

	test("stores nonempty routing snapshots and terminal updates as JSON arrays", async () => {
		const agentId = crypto.randomUUID();
		await db.insert(schema.agentProfile).values({
			id: agentId,
			userId,
			kind: "persistent",
			username: `adapter-${agentId.slice(0, 8)}`,
			name: "Adapter agent",
			visibility: "private",
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		await db.insert(schema.eventSubscription).values({ agentId, type: event.type });
		const next = { ...event, id: "terminal-update" };
		const initial = await capture(userId, { event: next });

		expect(initial.routing).toHaveLength(1);
		expect(initial.routing[0]).toMatchObject({ agentId, runtimeId: null, outcome: "matches" });
		await publish(userId, { event: next }, new AbortController().signal);

		const [stored] = await db
			.select()
			.from(schema.eventPublication)
			.where(eq(schema.eventPublication.id, initial.id));

		expect(stored?.routing[0]).toMatchObject({ agentId, outcome: "revoked" });
		expect(stored?.input).toEqual({ event: next, subscriptionId: null });
	});
});
