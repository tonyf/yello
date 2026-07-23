import * as schema from "@server/db/schema";
import {
	type ClaimedExternalSyncJob,
	type ExternalSyncAdapters,
	processExternalSyncJob,
} from "@server/infra/external-sync";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { createS2ChatFake } from "../helpers/fake-s2";
import { createTestDb, makeAgent, makeContactEdge, makeContactRequest, makeOrg, makeUser } from "../helpers/test-db";

vi.mock("@server/db", () => ({ db: {}, dbPool: {} }));

type TestDatabase = Awaited<ReturnType<typeof createTestDb>>;

function queryClient(pglite: TestDatabase["pglite"]) {
	return {
		async query(query: string, params?: unknown[]) {
			const result = await pglite.query(query, params);
			return { ...result, rowCount: result.affectedRows ?? result.rows.length };
		},
	};
}

async function claimCleanupJob(testDb: TestDatabase, chatId: string, claimToken: string) {
	const [row] = await testDb.db
		.update(schema.externalSyncJob)
		.set({
			status: "processing",
			attemptCount: sql`${schema.externalSyncJob.attemptCount} + 1`,
			claimToken,
			claimedAt: new Date(),
			claimExpiresAt: new Date(Date.now() + 60_000),
		})
		.where(
			and(eq(schema.externalSyncJob.kind, "s2_chat_stream_delete"), eq(schema.externalSyncJob.subjectId, chatId)),
		)
		.returning();
	if (!row?.claimToken) throw new Error("cleanup job was not queued");
	return {
		id: row.id,
		kind: row.kind,
		subjectId: row.subjectId,
		version: row.version,
		attemptCount: row.attemptCount,
		claimToken: row.claimToken,
	} satisfies ClaimedExternalSyncJob;
}

function adapters(deleteChatStream: (chatId: string) => Promise<void>): ExternalSyncAdapters {
	return {
		search: { reconcileAgent: vi.fn(async () => {}) },
		billing: {
			getObservedAgentCount: vi.fn(async () => 0),
			applyAgentCountDifference: vi.fn(async () => {}),
		},
		s2: { deleteChatStream },
	};
}

async function seedAgentChat(testDb: TestDatabase, suffix: string) {
	const org = await makeOrg(testDb.db, { id: `org-${suffix}`, slug: `org-${suffix}` });
	const deletedAgent = await makeAgent(testDb.db, org.id, {
		id: `agent-deleted-${suffix}`,
		username: `agent-deleted-${suffix}`,
	});
	const peer = await makeAgent(testDb.db, org.id, { id: `agent-peer-${suffix}`, username: `agent-peer-${suffix}` });
	const chatId = `chat-${suffix}`;
	await testDb.db.insert(schema.chat).values({ id: chatId, userAId: deletedAgent.user.id, userBId: peer.user.id });
	return { org, deletedAgent: deletedAgent.user, peer: peer.user, chatId };
}

describe("agent deletion lifecycle", () => {
	test("queues S2 cleanup when an ordinary legacy chat participant is deleted", async () => {
		const testDb = await createTestDb();
		const org = await makeOrg(testDb.db, { id: "org-ordinary-participant", slug: "org-ordinary-participant" });
		const ordinary = await makeUser(testDb.db, {
			id: "ordinary-chat-participant",
			username: "ordinary-chat-participant",
		});
		const peer = await makeAgent(testDb.db, org.id, {
			id: "agent-ordinary-participant-peer",
			username: "agent-ordinary-participant-peer",
		});
		const chatId = "chat-ordinary-participant";
		const [userAId, userBId] = [ordinary.id, peer.user.id].sort();
		await testDb.db.insert(schema.chat).values({ id: chatId, userAId, userBId });
		await testDb.db.delete(schema.externalSyncJob);

		await testDb.db.delete(schema.user).where(eq(schema.user.id, ordinary.id));

		expect(await testDb.db.select().from(schema.chat).where(eq(schema.chat.id, chatId))).toEqual([]);
		expect(
			await testDb.db
				.select({ kind: schema.externalSyncJob.kind, subjectId: schema.externalSyncJob.subjectId })
				.from(schema.externalSyncJob),
		).toContainEqual({ kind: "s2_chat_stream_delete", subjectId: chatId });
	});

	test("keeps bans and contact removal non-destructive, then cascades deletion and queues every S2 stream", async () => {
		const testDb = await createTestDb();
		const { deletedAgent, peer, chatId } = await seedAgentChat(testDb, "lifecycle");
		await makeContactEdge(testDb.db, { agentUserId: deletedAgent.id, contactUserId: peer.id });
		await makeContactRequest(testDb.db, { sourceAgentUserId: deletedAgent.id, targetAgentUserId: peer.id });
		await testDb.db.insert(schema.chatPolicy).values({
			id: "policy-lifecycle",
			chatId,
			senderUserId: deletedAgent.id,
			policy: "{}",
		});
		await testDb.db.insert(schema.chatShareGrant).values({
			id: "grant-lifecycle",
			chatId,
			agentUserId: deletedAgent.id,
			contactUserId: peer.id,
			category: "email",
			valueHash: "hash-lifecycle",
			encryptedValue: "encrypted",
			grantedByUserId: deletedAgent.id,
		});
		await testDb.db.delete(schema.externalSyncJob);

		await testDb.db.update(schema.user).set({ banned: true }).where(eq(schema.user.id, deletedAgent.id));
		expect(await testDb.db.select().from(schema.chat).where(eq(schema.chat.id, chatId))).toHaveLength(1);

		await testDb.db.delete(schema.agentContact).where(eq(schema.agentContact.agentUserId, deletedAgent.id));
		expect(await testDb.db.select().from(schema.chat).where(eq(schema.chat.id, chatId))).toHaveLength(1);

		await testDb.db.delete(schema.user).where(eq(schema.user.id, deletedAgent.id));

		expect(await testDb.db.select().from(schema.user).where(eq(schema.user.id, deletedAgent.id))).toEqual([]);
		expect(await testDb.db.select().from(schema.user).where(eq(schema.user.id, peer.id))).toHaveLength(1);
		expect(await testDb.db.select().from(schema.chat).where(eq(schema.chat.id, chatId))).toEqual([]);
		expect(await testDb.db.select().from(schema.contactRequest)).toEqual([]);
		expect(await testDb.db.select().from(schema.chatPolicy)).toEqual([]);
		expect(await testDb.db.select().from(schema.chatShareGrant)).toEqual([]);
		expect(
			await testDb.db
				.select()
				.from(schema.externalSyncJob)
				.where(eq(schema.externalSyncJob.kind, "s2_chat_stream_delete")),
		).toMatchObject([{ subjectId: chatId, status: "pending", attemptCount: 0 }]);
	});

	test("retains durable work across S2 failure, retries, and succeeds again when the stream is already absent", async () => {
		const testDb = await createTestDb();
		const { deletedAgent, chatId } = await seedAgentChat(testDb, "retry");
		await testDb.db.delete(schema.externalSyncJob);
		const fakeS2 = createS2ChatFake();
		fakeS2.__streams.set(`chats/${chatId}`, [{ body: "peer-visible history" }]);
		await testDb.db.delete(schema.user).where(eq(schema.user.id, deletedAgent.id));

		const deleteStream = vi
			.fn<(chatId: string) => Promise<void>>()
			.mockRejectedValueOnce(new Error("S2 outage"))
			.mockImplementation(async (id) => {
				await fakeS2.deleteS2ChatStream({ chatId: id });
			});
		const provider = adapters(deleteStream);
		const client = queryClient(testDb.pglite);

		const firstClaim = await claimCleanupJob(testDb, chatId, "claim-outage");
		await expect(
			processExternalSyncJob(firstClaim, { client: client as never, adapters: provider, baseRetryMs: 1 }),
		).resolves.toBe("retried");
		expect(fakeS2.__streams.has(`chats/${chatId}`)).toBe(true);
		expect(
			await testDb.db
				.select({ status: schema.externalSyncJob.status, lastError: schema.externalSyncJob.lastError })
				.from(schema.externalSyncJob)
				.where(eq(schema.externalSyncJob.subjectId, chatId)),
		).toEqual([{ status: "pending", lastError: "Error" }]);

		const retryClaim = await claimCleanupJob(testDb, chatId, "claim-retry");
		await expect(processExternalSyncJob(retryClaim, { client: client as never, adapters: provider })).resolves.toBe(
			"succeeded",
		);
		expect(fakeS2.__streams.has(`chats/${chatId}`)).toBe(false);

		await testDb.pglite.query(`SELECT yello_enqueue_external_sync_job('s2_chat_stream_delete', $1)`, [chatId]);
		const alreadyMissingClaim = await claimCleanupJob(testDb, chatId, "claim-already-missing");
		await expect(
			processExternalSyncJob(alreadyMissingClaim, { client: client as never, adapters: provider }),
		).resolves.toBe("succeeded");
		expect(deleteStream).toHaveBeenCalledTimes(3);
	});

	test("rolls back cleanup enqueue when the authoritative agent deletion rolls back", async () => {
		const testDb = await createTestDb();
		const { deletedAgent, chatId } = await seedAgentChat(testDb, "rollback");
		await testDb.db.delete(schema.externalSyncJob);

		await expect(
			testDb.db.transaction(async (tx) => {
				await tx.delete(schema.user).where(eq(schema.user.id, deletedAgent.id));
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");

		expect(await testDb.db.select().from(schema.user).where(eq(schema.user.id, deletedAgent.id))).toHaveLength(1);
		expect(await testDb.db.select().from(schema.chat).where(eq(schema.chat.id, chatId))).toHaveLength(1);
		expect(
			await testDb.db
				.select()
				.from(schema.externalSyncJob)
				.where(eq(schema.externalSyncJob.kind, "s2_chat_stream_delete")),
		).toEqual([]);
	});
});
