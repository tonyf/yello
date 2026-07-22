import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { createTestDb, makeAgent, makeOrg, makePersonalAgent, makeUser } from "../helpers/test-db";

async function jobs(db: Awaited<ReturnType<typeof createTestDb>>["db"]) {
	return db
		.select()
		.from(schema.externalSyncJob)
		.orderBy(schema.externalSyncJob.kind, schema.externalSyncJob.subjectId);
}

describe("external sync baseline triggers", () => {
	test("atomically coalesces mutations and increments the desired-state version", async () => {
		const { db } = await createTestDb();
		const owner = await makeUser(db, { id: "owner", username: "owner" });
		await db.delete(schema.externalSyncJob);

		await db.update(schema.user).set({ name: "Owner 2" }).where(eq(schema.user.id, owner.id));
		await db.update(schema.user).set({ name: "Owner 3" }).where(eq(schema.user.id, owner.id));

		expect(await jobs(db)).toMatchObject([
			{ kind: "agent_billing", subjectId: owner.id, version: 2, status: "pending", attemptCount: 0 },
		]);
		// PGlite bootstrap makes the first test in this file spike past the default
		// 5s under full-suite parallelism while passing comfortably in isolation.
	}, 15_000);

	test("covers personal and organization cascades while preserving deleted subject ids", async () => {
		const { db } = await createTestDb();
		const personalOwner = await makeUser(db, { id: "personal-owner", username: "personal-owner" });
		const personalAgent = await makePersonalAgent(db, personalOwner.id, {
			id: "personal-agent",
			username: "personal-agent",
		});
		const org = await makeOrg(db, { id: "org-owner", slug: "org-owner" });
		const orgAgent = await makeAgent(db, org.id, { id: "org-agent", username: "org-agent" });
		await db.delete(schema.externalSyncJob);

		await db.delete(schema.user).where(eq(schema.user.id, personalOwner.id));
		await db.delete(schema.organization).where(eq(schema.organization.id, org.id));

		const rows = await jobs(db);
		expect(rows).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: "agent_search", subjectId: personalAgent.user.id }),
				expect.objectContaining({ kind: "agent_search", subjectId: orgAgent.user.id }),
				expect.objectContaining({ kind: "agent_billing", subjectId: personalOwner.id }),
				expect.objectContaining({ kind: "agent_billing", subjectId: org.id }),
			]),
		);
		expect(await db.select().from(schema.user).where(eq(schema.user.id, personalAgent.user.id))).toEqual([]);
		expect(await db.select().from(schema.user).where(eq(schema.user.id, orgAgent.user.id))).toEqual([]);
	});

	test("enqueues both billing owners and search truth on ownership changes", async () => {
		const { db } = await createTestDb();
		const first = await makeUser(db, { id: "first-owner", username: "first-owner" });
		const second = await makeUser(db, { id: "second-owner", username: "second-owner" });
		const agent = await makePersonalAgent(db, first.id, { id: "moving-agent", username: "moving-agent" });
		await db.delete(schema.externalSyncJob);

		await db
			.update(schema.agentOwnership)
			.set({ ownerUserId: second.id, updatedAt: new Date() })
			.where(eq(schema.agentOwnership.agentUserId, agent.user.id));

		const rows = await jobs(db);
		expect(rows).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: "agent_search", subjectId: agent.user.id }),
				expect.objectContaining({ kind: "agent_billing", subjectId: first.id }),
				expect.objectContaining({ kind: "agent_billing", subjectId: second.id }),
			]),
		);
	});

	test("rolls enqueued jobs back with the originating mutation", async () => {
		const { db } = await createTestDb();
		const owner = await makeUser(db, { id: "rollback-owner", username: "rollback-owner" });
		await db.delete(schema.externalSyncJob);

		await expect(
			db.transaction(async (tx) => {
				await tx.update(schema.user).set({ name: "Never committed" }).where(eq(schema.user.id, owner.id));
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");

		expect(await jobs(db)).toEqual([]);
	});
});
