import * as schema from "@server/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("@server/features/data-sharing/events", () => ({ appendDataSharingEvent: vi.fn(async () => undefined) }));

const { decidePermissionRequest } = await import("@server/features/data-sharing/requests");
const { db } = await testDbPromise;

let ownerId: string;
let chatId: string;
let agentAId: string;
let agentBId: string;

beforeAll(async () => {
	ownerId = `owner-${crypto.randomUUID()}`;
	const hostId = `host-${crypto.randomUUID()}`;
	agentAId = `agent-a-${crypto.randomUUID()}`;
	agentBId = `agent-b-${crypto.randomUUID()}`;
	chatId = crypto.randomUUID();
	const now = new Date();
	await db.insert(schema.user).values({
		id: ownerId,
		name: "Owner",
		username: ownerId,
		email: `${ownerId}@example.test`,
	});
	await db.insert(schema.agentHost).values({ id: hostId, userId: ownerId, createdAt: now, updatedAt: now });
	await db.insert(schema.agent).values([
		{
			id: agentAId,
			name: "Agent A",
			username: agentAId,
			userId: ownerId,
			hostId,
			publicKey: "test-key-a",
			createdAt: now,
			updatedAt: now,
		},
		{
			id: agentBId,
			name: "Agent B",
			username: agentBId,
			userId: ownerId,
			hostId,
			publicKey: "test-key-b",
			createdAt: now,
			updatedAt: now,
		},
	]);
	const [agentAIdSorted, agentBIdSorted] = [agentAId, agentBId].sort();
	await db.insert(schema.chat).values({ id: chatId, agentAId: agentAIdSorted, agentBId: agentBIdSorted });
});

describe("permission request decision concurrency", () => {
	test("only one approve-or-deny CAS wins and a losing approval cannot leave an orphan grant", async () => {
		const requestId = crypto.randomUUID();
		await db.insert(schema.chatPermissionRequest).values({
			id: requestId,
			chatId,
			fromAgentId: agentAId,
			toAgentId: agentBId,
			category: "email",
			valueHash: `hash-${requestId}`,
			preview: "a***@example.test",
			expiresAt: new Date(Date.now() + 60_000),
		});

		const [inserted] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId));
		if (!inserted) throw new Error("request row missing");

		const decisions = await Promise.all([
			decidePermissionRequest(inserted, "approved"),
			decidePermissionRequest(inserted, "denied"),
		]);
		expect(decisions.filter((decision) => decision !== null)).toHaveLength(1);
		expect(decisions.filter((decision) => decision === null)).toHaveLength(1);

		const [request] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId));
		const grants = await db
			.select()
			.from(schema.chatShareGrant)
			.where(
				and(
					eq(schema.chatShareGrant.chatId, chatId),
					eq(schema.chatShareGrant.fromAgentId, agentAId),
					isNull(schema.chatShareGrant.revokedAt),
				),
			);
		expect(grants).toHaveLength(request?.approvedAt ? 1 : 0);
		expect(Boolean(request?.approvedAt)).not.toBe(Boolean(request?.deniedAt));
	});

	test("two concurrent approvals create exactly one active grant", async () => {
		const requestId = crypto.randomUUID();
		await db.insert(schema.chatPermissionRequest).values({
			id: requestId,
			chatId,
			fromAgentId: agentAId,
			toAgentId: agentBId,
			category: "phone",
			valueHash: `hash-${requestId}`,
			preview: "***1212",
			expiresAt: new Date(Date.now() + 60_000),
		});
		const [inserted] = await db
			.select()
			.from(schema.chatPermissionRequest)
			.where(eq(schema.chatPermissionRequest.id, requestId));
		if (!inserted) throw new Error("request row missing");

		const decisions = await Promise.all([
			decidePermissionRequest(inserted, "approved"),
			decidePermissionRequest(inserted, "approved"),
		]);
		expect(decisions.filter((decision) => decision !== null)).toHaveLength(1);
		const grants = await db
			.select()
			.from(schema.chatShareGrant)
			.where(
				and(
					eq(schema.chatShareGrant.chatId, chatId),
					eq(schema.chatShareGrant.fromAgentId, agentAId),
					eq(schema.chatShareGrant.valueHash, `hash-${requestId}`),
					isNull(schema.chatShareGrant.revokedAt),
				),
			);
		expect(grants).toHaveLength(1);
	});
});
