import { describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@/db", async () => ({ db: (await testDbPromise).db }));

const { db } = await testDbPromise;
const schema = await import("@/db/schema");
const { getLatestAgentLastUsedAt } = await import("@/lib/agent-activity");
const { makeUser } = await import("../helpers/test-db");

describe("getLatestAgentLastUsedAt", () => {
	test("returns the newest non-null activity across an agent user's runtimes", async () => {
		const user = await makeUser(db, {
			id: "activity-agent-user",
			role: "agent",
			agentAuthId: "activity-auth",
		});
		const now = new Date("2026-07-11T12:00:00.000Z");
		await db.insert(schema.agentHost).values({
			id: "activity-host",
			name: "Activity Host",
			userId: user.id,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agent).values([
			{
				id: "activity-runtime-never-used",
				name: "Never used",
				userId: user.id,
				hostId: "activity-host",
				publicKey: "activity-key-never",
				lastUsedAt: null,
				createdAt: now,
				updatedAt: now,
			},
			{
				id: "activity-runtime-older",
				name: "Older",
				userId: user.id,
				hostId: "activity-host",
				publicKey: "activity-key-older",
				lastUsedAt: new Date("2026-07-09T12:00:00.000Z"),
				createdAt: now,
				updatedAt: now,
			},
			{
				id: "activity-runtime-newer",
				name: "Newer",
				userId: user.id,
				hostId: "activity-host",
				publicKey: "activity-key-newer",
				lastUsedAt: new Date("2026-07-10T12:00:00.000Z"),
				createdAt: now,
				updatedAt: now,
			},
		]);

		await expect(getLatestAgentLastUsedAt(user.id)).resolves.toEqual(new Date("2026-07-10T12:00:00.000Z"));
	});

	test("returns null when every runtime has never been used", async () => {
		const user = await makeUser(db, {
			id: "activity-inactive-agent-user",
			role: "agent",
			agentAuthId: "activity-inactive-auth",
		});
		const now = new Date("2026-07-11T12:00:00.000Z");
		await db.insert(schema.agentHost).values({
			id: "activity-inactive-host",
			name: "Inactive Host",
			userId: user.id,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agent).values({
			id: "activity-inactive-runtime",
			name: "Inactive",
			userId: user.id,
			hostId: "activity-inactive-host",
			publicKey: "activity-key-inactive",
			lastUsedAt: null,
			createdAt: now,
			updatedAt: now,
		});

		await expect(getLatestAgentLastUsedAt(user.id)).resolves.toBeNull();
	});
});
