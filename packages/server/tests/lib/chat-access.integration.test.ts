import * as schema from "@server/db/schema";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));

const { withChatMutationRelationship } = await import("@server/features/chat/access");
const { db } = await testDbPromise;

let agentAId: string;
let agentBId: string;

beforeAll(async () => {
	const now = new Date();
	const ownerAId = `owner-a-${crypto.randomUUID()}`;
	const ownerBId = `owner-b-${crypto.randomUUID()}`;
	const hostAId = `host-a-${crypto.randomUUID()}`;
	const hostBId = `host-b-${crypto.randomUUID()}`;
	agentAId = `agent-a-${crypto.randomUUID()}`;
	agentBId = `agent-b-${crypto.randomUUID()}`;
	await db.insert(schema.user).values([
		{ id: ownerAId, name: "Owner A", username: ownerAId, email: `${ownerAId}@example.test` },
		{ id: ownerBId, name: "Owner B", username: ownerBId, email: `${ownerBId}@example.test` },
	]);
	await db.insert(schema.agentHost).values([
		{ id: hostAId, userId: ownerAId, createdAt: now, updatedAt: now },
		{ id: hostBId, userId: ownerBId, createdAt: now, updatedAt: now },
	]);
	await db.insert(schema.agent).values([
		{
			id: agentAId,
			name: "Agent A",
			username: agentAId,
			userId: ownerAId,
			hostId: hostAId,
			publicKey: "test-key-a",
			createdAt: now,
			updatedAt: now,
		},
		{
			id: agentBId,
			name: "Agent B",
			username: agentBId,
			userId: ownerBId,
			hostId: hostBId,
			publicKey: "test-key-b",
			createdAt: now,
			updatedAt: now,
		},
	]);
});

describe("chat relationship mutation fence", () => {
	test("a contact removal waits until the protected mutation completes", async () => {
		await db.insert(schema.contact).values([
			{ id: crypto.randomUUID(), agentId: agentAId, peerAgentId: agentBId },
			{ id: crypto.randomUUID(), agentId: agentBId, peerAgentId: agentAId },
		]);
		let removal: Promise<unknown> | undefined;
		let removalSettled = false;

		await withChatMutationRelationship(
			{ agentAId, agentBId },
			async () => {
				removal = db
					.delete(schema.contact)
					.where(and(eq(schema.contact.agentId, agentAId), eq(schema.contact.peerAgentId, agentBId)))
					.then(() => {
						removalSettled = true;
					});
				await new Promise((resolve) => setTimeout(resolve, 10));
				expect(removalSettled).toBe(false);
			},
			"test.chat.send",
			"test",
		);
		await removal;
		expect(removalSettled).toBe(true);
	});
});
