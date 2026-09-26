import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ policy: vi.fn(), getConfig: vi.fn(), reconfigure: vi.fn() }));

vi.mock("@server/db", async () => {
	const { Pool } = await import("pg");
	const { drizzle } = await import("drizzle-orm/node-postgres");
	const { mergeRelationDefinitions } = await import("@server/db/merge-relations");
	const { relations } = await import("@server/db/relations");
	const { authRelations } = await import("@server/db/schema/auth");
	const client = new Pool({ connectionString: process.env.CHAT_RETENTION_TEST_DATABASE_URL, max: 10 });

	return { dbPool: client, db: drizzle({ client, relations: mergeRelationDefinitions(authRelations, relations) }) };
});

vi.mock("./retention-policy", () => ({ chatRetentionPolicy: provider.policy }));

vi.mock("@server/infra/s2", async () => {
	const { S2Error } = await import("@s2-dev/streamstore");

	return {
		getS2Basin: () => ({ streams: { getConfig: provider.getConfig, reconfigure: provider.reconfigure } }),
		isMissingS2Stream: (error: unknown) => error instanceof S2Error && error.status === 404,
	};
});

const testDatabaseUrl = process.env.CHAT_RETENTION_TEST_DATABASE_URL;

const enabled = Boolean(testDatabaseUrl?.match(/\/yello_(chat_retention|agent_bind)_test(?:\?|$)/));

if (process.env.CHAT_RETENTION_REQUIRE_DATABASE === "1" && !enabled)
	throw new Error("CHAT_RETENTION_TEST_DATABASE_URL must target a dedicated yello_chat_retention_test database");

describe.skipIf(!enabled)("retention claims with concurrent PostgreSQL workers", () => {
	let db: (typeof import("@server/db"))["db"];
	let dbPool: import("pg").Pool;
	let s: typeof import("@server/db/schema");
	let processChatRetentions: (typeof import("./retention"))["processChatRetentions"];
	const owner = crypto.randomUUID();
	// Sorts below every random peer id, as the pair check requires.
	const agent = `00000000-0000-4000-8000-${owner.slice(-12)}`;
	const chats: string[] = [];

	beforeAll(async () => {
		if (!testDatabaseUrl) return;
		const database = await import("@server/db");
		db = database.db;
		// SAFETY: the module factory above supplies the pg Pool.
		dbPool = database.dbPool as unknown as import("pg").Pool;
		s = await import("@server/db/schema");
		({ processChatRetentions } = await import("./retention"));
		const { newDirectionalLayout } = await import("@server/protocol/directional");
		const now = new Date();

		await db
			.insert(s.user)
			.values({ id: owner, name: "Owner", email: `${owner}@example.test`, createdAt: now, updatedAt: now });
		const peers = Array.from({ length: 200 }, () => crypto.randomUUID());

		const profile = (id: string, username: string) => ({
			id,
			userId: owner,
			name: "Agent",
			username,
			createdAt: now,
			updatedAt: now,
		});

		await db
			.insert(s.agentProfile)
			.values([profile(agent, `r-${owner}`), ...peers.map((id, i) => profile(id, `r-${owner}-${i}`))]);

		for (const peer of peers) {
			const id = crypto.randomUUID();
			chats.push(id);
			await db
				.insert(s.chat)
				.values({ id, agentAId: agent, agentBId: peer, storage: newDirectionalLayout(id, agent, peer) });
		}
	}, 60_000);

	afterAll(async () => {
		if (!db) return;
		await db.delete(s.user).where(eq(s.user.id, owner));
		await dbPool.end();
	});

	it("gives each due job to exactly one worker", async () => {
		provider.policy.mockResolvedValue({ ageSecs: 864000 });
		provider.reconfigure.mockResolvedValue({});
		// Slow storage keeps claims overlapping across workers.
		provider.getConfig.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 2));

			return { retentionPolicy: { ageSecs: 604800 } };
		});

		const worker = async () => {
			while ((await processChatRetentions()) > 0) {
				// Drain until no job is due.
			}
		};

		await Promise.all(Array.from({ length: 8 }, worker));

		const streams = new Set(
			(await db.select({ storage: s.chat.storage }).from(s.chat).where(inArray(s.chat.id, chats))).flatMap((chat) =>
				(chat.storage as { directions: { streamId: string }[] }).directions.map((d) => d.streamId),
			),
		);

		const configured = provider.getConfig.mock.calls
			.map(([input]) => (input as { stream: string }).stream)
			.filter((stream) => streams.has(stream));

		expect(configured).toHaveLength(streams.size);
		expect(new Set(configured).size).toBe(streams.size);

		const jobs = await db.select().from(s.chatRetention).where(inArray(s.chatRetention.chatId, chats));
		expect(jobs).toHaveLength(chats.length);

		for (const job of jobs) {
			expect(job.leaseToken).toBeNull();
			expect(job.attempts).toBe(0);
			expect(job.nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
		}
	}, 60_000);
});
