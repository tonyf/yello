import { describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));

const { db } = await testDbPromise;
const schema = await import("@server/db/schema");
const { getLatestAgentLastUsedAt } = await import("@server/features/agents/agent-activity");
const { makeUser } = await import("../helpers/test-db");

describe("getLatestAgentLastUsedAt", () => {
	test("returns the newest non-null activity across active linked runtimes", async () => {
		const yelloAgent = await makeUser(db, {
			id: "activity-agent-user",
			role: "agent",
			agentAuthId: "activity-auth",
		});
		const approver = await makeUser(db, { id: "activity-approver" });
		const now = new Date("2026-07-11T12:00:00.000Z");
		await db.insert(schema.agentHost).values({
			id: "activity-host",
			name: "Activity Host",
			userId: approver.id,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agent).values([
			{
				id: "activity-runtime-never-used",
				name: "Never used",
				userId: approver.id,
				hostId: "activity-host",
				publicKey: "activity-key-never",
				lastUsedAt: null,
				createdAt: now,
				updatedAt: now,
			},
			{
				id: "activity-runtime-older",
				name: "Older",
				userId: approver.id,
				hostId: "activity-host",
				publicKey: "activity-key-older",
				lastUsedAt: new Date("2026-07-09T12:00:00.000Z"),
				createdAt: now,
				updatedAt: now,
			},
			{
				id: "activity-runtime-newer",
				name: "Newer",
				userId: approver.id,
				hostId: "activity-host",
				publicKey: "activity-key-newer",
				lastUsedAt: new Date("2026-07-10T12:00:00.000Z"),
				createdAt: now,
				updatedAt: now,
			},
		]);
		await db.insert(schema.agentRuntimeLink).values([
			{
				id: "activity-link-never",
				yelloAgentUserId: yelloAgent.id,
				authAgentId: "activity-runtime-never-used",
				authHostId: "activity-host",
				approvalRequestId: "activity-approval-never",
				approvedByUserId: approver.id,
				status: "active",
			},
			{
				id: "activity-link-older",
				yelloAgentUserId: yelloAgent.id,
				authAgentId: "activity-runtime-older",
				authHostId: "activity-host",
				approvalRequestId: "activity-approval-older",
				approvedByUserId: approver.id,
				status: "active",
			},
			{
				id: "activity-link-newer",
				yelloAgentUserId: yelloAgent.id,
				authAgentId: "activity-runtime-newer",
				authHostId: "activity-host",
				approvalRequestId: "activity-approval-newer",
				approvedByUserId: approver.id,
				status: "active",
			},
		]);

		await expect(getLatestAgentLastUsedAt(yelloAgent.id)).resolves.toEqual(new Date("2026-07-10T12:00:00.000Z"));
	});

	test("returns null when every runtime has never been used", async () => {
		const yelloAgent = await makeUser(db, {
			id: "activity-inactive-agent-user",
			role: "agent",
			agentAuthId: "activity-inactive-auth",
		});
		const approver = await makeUser(db, { id: "activity-inactive-approver" });
		const now = new Date("2026-07-11T12:00:00.000Z");
		await db.insert(schema.agentHost).values({
			id: "activity-inactive-host",
			name: "Inactive Host",
			userId: approver.id,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agent).values({
			id: "activity-inactive-runtime",
			name: "Inactive",
			userId: approver.id,
			hostId: "activity-inactive-host",
			publicKey: "activity-key-inactive",
			lastUsedAt: null,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentRuntimeLink).values({
			id: "activity-inactive-link",
			yelloAgentUserId: yelloAgent.id,
			authAgentId: "activity-inactive-runtime",
			authHostId: "activity-inactive-host",
			approvalRequestId: "activity-inactive-approval",
			approvedByUserId: approver.id,
			status: "active",
		});

		await expect(getLatestAgentLastUsedAt(yelloAgent.id)).resolves.toBeNull();
	});
});
