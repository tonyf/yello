import { and, eq, or, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { hashShareValueForCategory } from "@/lib/chat-permissions";
import { makeAgent, makeContactEdge, makeContactRequest, makeHuman, makeOrg } from "../helpers/test-db";

// Real PGlite database + in-memory S2 fake; auth mocked, everything else real.
const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});
const s2FakePromise = vi.hoisted(async () => {
	const { createS2ChatFake } = await import("../helpers/fake-s2");
	return createS2ChatFake();
});
const failureInjection = vi.hoisted(() => ({
	appendBefore: 0,
	appendAfter: 0,
	occupyExpectedSequence: 0,
	webhookBefore: 0,
	webhookAfter: 0,
}));

let currentUser: { id: string; role?: string | null } = { id: "unset" };

vi.mock("@/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@/lib/s2-chat", async () => {
	const fake = await s2FakePromise;
	const append = fake.appendChatMessage;
	return {
		...fake,
		appendChatMessage: async (...args: Parameters<typeof append>) => {
			if (failureInjection.occupyExpectedSequence > 0) {
				failureInjection.occupyExpectedSequence -= 1;
				const chatId = args[0].record.chatId;
				const stream = `chats/${chatId}`;
				const records = fake.__streams.get(stream) ?? [];
				records.push({ type: "unrelated-record" });
				fake.__streams.set(stream, records);
			}
			if (failureInjection.appendBefore > 0) {
				failureInjection.appendBefore -= 1;
				throw new Error("injected failure before S2 append");
			}
			const result = await append(...args);
			if (failureInjection.appendAfter > 0) {
				failureInjection.appendAfter -= 1;
				throw new Error("injected ambiguous S2 append response");
			}
			return result;
		},
	};
});
vi.mock("@/lib/webhook-delivery", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/webhook-delivery")>();
	return {
		...actual,
		enqueueWebhookDeliveriesForMessage: async (
			...args: Parameters<typeof actual.enqueueWebhookDeliveriesForMessage>
		) => {
			if (failureInjection.webhookBefore > 0) {
				failureInjection.webhookBefore -= 1;
				throw new Error("injected failure during webhook enqueue");
			}
			const result = await actual.enqueueWebhookDeliveriesForMessage(...args);
			if (failureInjection.webhookAfter > 0) {
				failureInjection.webhookAfter -= 1;
				throw new Error("injected failure before send completion");
			}
			return result;
		},
	};
});
vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAgentCapability: vi.fn(() => null),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set(
			"agentSession",
			currentUser.role === "agent"
				? { agent: { capabilityGrants: [{ capability: "chats:create", status: "active" }] } }
				: null,
		);
		await next();
	}),
}));

const appPromise = import("@/api/chats").then((m) => m.default);
const relationshipServicePromise = import("@/lib/contact-relationships");
const chatServicePromise = import("@/lib/chats");

async function send(path: string, body: unknown, method = "POST") {
	const app = await appPromise;
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("chats (integration)", () => {
	let db: Awaited<typeof testDbPromise>["db"];
	const encryptionKey = Buffer.from(new Uint8Array(32).fill(13)).toString("base64url");

	beforeEach(async () => {
		db = (await testDbPromise).db;
		Object.assign(failureInjection, {
			appendBefore: 0,
			appendAfter: 0,
			occupyExpectedSequence: 0,
			webhookBefore: 0,
			webhookAfter: 0,
		});
		process.env.SECRETS_ENCRYPTION_KEY = encryptionKey;
		const { resetSecretEncryptionKeyCache } = await import("@/lib/secret-encryption");
		resetSecretEncryptionKeyCache();
	});

	afterEach(async () => {
		delete process.env.SECRETS_ENCRYPTION_KEY;
		const { resetSecretEncryptionKeyCache } = await import("@/lib/secret-encryption");
		resetSecretEncryptionKeyCache();
	});

	async function setupChatPair() {
		const org = await makeOrg(db);
		const agentA = await makeAgent(db, org.id);
		const agentB = await makeAgent(db, org.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		return { org, agentA, agentB, chat };
	}

	async function addEndpoint(targetAgentUserId: string) {
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				yelloAgentUserId: targetAgentUserId,
				url: "https://recipient.example.test/hook",
				signingSecret: "secret",
			})
			.returning();
		if (!endpoint) throw new Error("failed to insert endpoint");
		return endpoint;
	}

	async function attemptsForEndpoint(endpointId: string) {
		return db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpointId));
	}

	async function expectOneLogicalSend(chatId: string, endpointId: string, clientMessageId: string) {
		const s2 = await s2FakePromise;
		const records = s2.__streams.get(`chats/${chatId}`) ?? [];
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ id: clientMessageId, chatId });
		expect(await attemptsForEndpoint(endpointId)).toHaveLength(1);
	}

	it("converges concurrent chat creation on one sorted participant pair", async () => {
		const org = await makeOrg(db);
		const agentA = await makeAgent(db, org.id);
		const agentB = await makeAgent(db, org.id);
		currentUser = agentA.user;
		const body = { peerAgentUserId: agentB.user.id };

		const responses = await Promise.all([send("/", body), send("/", body)]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
		const payloads = await Promise.all(responses.map((response) => response.json() as Promise<{ id: string }>));
		expect(payloads[0]?.id).toBe(payloads[1]?.id);

		const [sortedA, sortedB] = [agentA.user.id, agentB.user.id].sort();
		const chats = await db
			.select()
			.from(schema.chat)
			.where(and(eq(schema.chat.userAId, sortedA), eq(schema.chat.userBId, sortedB)));
		expect(chats).toHaveLength(1);
	});

	it("rejects cross-owner chat creation when bilateral edges outlive an inactive relationship", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		const { withContactRelationshipMutation } = await relationshipServicePromise;
		await withContactRelationshipMutation(agentA.user.id, agentB.user.id, async () => undefined, {
			operation: "test.seed-relationship",
			operationRef: "inactive-chat-create",
		});
		await db
			.update(schema.contactRelationship)
			.set({ status: "removed" })
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);
		currentUser = agentA.user;

		const response = await send("/", { peerAgentUserId: agentB.user.id });

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: "Participants must share an owner scope or be active contacts",
		});
		const [sortedA, sortedB] = [agentA.user.id, agentB.user.id].sort();
		expect(
			await db
				.select()
				.from(schema.chat)
				.where(and(eq(schema.chat.userAId, sortedA), eq(schema.chat.userBId, sortedB))),
		).toEqual([]);
	});

	it("derives write eligibility from owner scope and coordinated bilateral contacts", async () => {
		const internal = await setupChatPair();
		const { getChatWriteEligibility } = await chatServicePromise;
		expect(await getChatWriteEligibility(internal.chat)).toEqual({
			allowed: true,
			scope: "internal",
			reason: null,
		});

		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		const [userAId, userBId] = [agentA.user.id, agentB.user.id].sort();
		const [externalChat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId, userBId })
			.returning();
		if (!externalChat) throw new Error("failed to insert external chat");
		expect(await getChatWriteEligibility(externalChat)).toEqual({
			allowed: false,
			scope: null,
			reason: "contact_inactive",
		});

		const { withContactRelationshipMutation } = await relationshipServicePromise;
		await withContactRelationshipMutation(agentA.user.id, agentB.user.id, async () => undefined, {
			operation: "test.seed-relationship",
			operationRef: "write-eligibility",
		});

		expect(await getChatWriteEligibility(externalChat)).toEqual({
			allowed: true,
			scope: "contacts",
			reason: null,
		});

		await db
			.update(schema.contactRelationship)
			.set({ status: "removing" })
			.where(and(eq(schema.contactRelationship.userAId, userAId), eq(schema.contactRelationship.userBId, userBId)));
		expect(await getChatWriteEligibility(externalChat)).toEqual({
			allowed: false,
			scope: null,
			reason: "contact_inactive",
		});

		await db
			.update(schema.contactRelationship)
			.set({ status: "active" })
			.where(and(eq(schema.contactRelationship.userAId, userAId), eq(schema.contactRelationship.userBId, userBId)));
		await db
			.delete(schema.agentContact)
			.where(
				and(
					eq(schema.agentContact.agentUserId, agentA.user.id),
					eq(schema.agentContact.contactUserId, agentB.user.id),
				),
			);
		expect(await getChatWriteEligibility(externalChat)).toEqual({
			allowed: false,
			scope: null,
			reason: "contact_inactive",
		});

		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await db
			.update(schema.contactRelationship)
			.set({ status: "removed" })
			.where(and(eq(schema.contactRelationship.userAId, userAId), eq(schema.contactRelationship.userBId, userBId)));
		expect(await getChatWriteEligibility(externalChat)).toEqual({
			allowed: false,
			scope: null,
			reason: "contact_inactive",
		});
	});

	it("resumes the same content for the same author-scoped client message id", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		const body = { content: "idempotent hello", clientMessageId: "stable-message" };

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		const retry = await send(`/${chat.id}/messages`, body);

		expect(retry.status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
	});

	it("returns 409 when the same author-scoped client message id is reused with different content", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;

		expect(
			(await send(`/${chat.id}/messages`, { content: "original", clientMessageId: "conflicting-message" })).status,
		).toBe(201);
		const conflict = await send(`/${chat.id}/messages`, {
			content: "changed",
			clientMessageId: "conflicting-message",
		});

		expect(conflict.status).toBe(409);
		await expectOneLogicalSend(chat.id, endpoint.id, "conflicting-message");
	});

	it("recovers an ambiguous post-append result by conditional retry and exact-record comparison", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.appendAfter = 1;
		const body = { content: "survives ambiguity", clientMessageId: "ambiguous-message" };

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		const recovered = await send(`/${chat.id}/messages`, body);

		expect(recovered.status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
	});

	it("advances safely when the durable expected sequence contains a different record", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.occupyExpectedSequence = 1;
		const body = { content: "must not append blindly", clientMessageId: "occupied-sequence-message" };

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		const records = (await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? [];
		expect(records).toHaveLength(2);
		expect(records[0]).toEqual({ type: "unrelated-record" });
		expect(records[1]).toMatchObject({ id: body.clientMessageId });
		expect(await attemptsForEndpoint(endpoint.id)).toHaveLength(1);
	});

	it("converges two distinct sends that race for the same S2 tail", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;

		const [first, second] = await Promise.all([
			send(`/${chat.id}/messages`, { content: "first concurrent send", clientMessageId: "concurrent-1" }),
			send(`/${chat.id}/messages`, { content: "second concurrent send", clientMessageId: "concurrent-2" }),
		]);

		expect([first.status, second.status]).toEqual([201, 201]);
		const records = (await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? [];
		expect(records).toHaveLength(2);
		expect(new Set(records.map((record) => (record as { id: string }).id))).toEqual(
			new Set(["concurrent-1", "concurrent-2"]),
		);
		expect(await attemptsForEndpoint(endpoint.id)).toHaveLength(2);
	});

	it("keeps encrypted reveals durable before an S2 record can expose their tokens", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		const plaintext = "tony@example.com";
		const grantId = crypto.randomUUID();
		await db.insert(schema.chatPolicy).values({
			id: crypto.randomUUID(),
			chatId: chat.id,
			senderUserId: agentA.user.id,
			policy: '{"version":1,"pii":{"email":"ask"}}',
		});
		await db.insert(schema.chatShareGrant).values({
			id: grantId,
			chatId: chat.id,
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
			category: "email",
			valueHash: await hashShareValueForCategory("email", plaintext),
			grantedByUserId: agentA.user.id,
		});
		currentUser = agentA.user;
		delete process.env.SECRETS_ENCRYPTION_KEY;
		const { decryptSecret, resetSecretEncryptionKeyCache } = await import("@/lib/secret-encryption");
		resetSecretEncryptionKeyCache();
		const body = { content: `Email ${plaintext}`, clientMessageId: "reveal-message" };

		expect([202, 503]).toContain((await send(`/${chat.id}/messages`, body)).status);
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);

		process.env.SECRETS_ENCRYPTION_KEY = encryptionKey;
		resetSecretEncryptionKeyCache();
		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		const [grant] = await db.select().from(schema.chatShareGrant).where(eq(schema.chatShareGrant.id, grantId));
		expect(grant?.encryptedValue).toBeTruthy();
		expect(grant?.encryptedValue).not.toContain(plaintext);
		expect(await decryptSecret(grant?.encryptedValue ?? "")).toBe(plaintext);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
	});

	it("retries safely after a failure before S2 append", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.appendBefore = 2;
		const body = { content: "retry before append", clientMessageId: "before-append-message" };

		expect([202, 503]).toContain((await send(`/${chat.id}/messages`, body)).status);
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);
		expect(await attemptsForEndpoint(endpoint.id)).toHaveLength(0);
		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
	});

	it("replays a failure during webhook enqueue without duplicating the S2 record or attempt", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.webhookBefore = 1;
		const body = { content: "retry webhook enqueue", clientMessageId: "webhook-message" };

		expect([202, 503]).toContain((await send(`/${chat.id}/messages`, body)).status);
		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
	});

	it("recovers an exact durable send after contact removal while rejecting every new send", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
			respondedAt: new Date(),
		});
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.webhookBefore = 1;
		const body = { content: "finish this durable send", clientMessageId: "remove-during-recovery" };

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(503);
		const [intentBeforeRemoval] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.clientMessageId, body.clientMessageId));
		expect(intentBeforeRemoval?.status).toBe("appended");
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(1);

		const { removeAgentContact } = await relationshipServicePromise;
		await expect(
			removeAgentContact({
				agentUserId: agentA.user.id,
				contactAgentUserId: agentB.user.id,
				removedByUserId: ownerA.user.id,
			}),
		).resolves.toMatchObject({ removed: true });

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
		const [completedIntent] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.clientMessageId, body.clientMessageId));
		expect(completedIntent?.status).toBe("completed");

		const fresh = await send(`/${chat.id}/messages`, {
			content: "must stay blocked",
			clientMessageId: "post-removal-fresh-send",
		});
		expect(fresh.status).toBe(403);
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(1);
		expect(
			await db
				.select()
				.from(schema.chatSendIntent)
				.where(eq(schema.chatSendIntent.clientMessageId, "post-removal-fresh-send")),
		).toEqual([]);
	});

	it("does not append a prepared intent after its external relationship is removed", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
			respondedAt: new Date(),
		});
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		currentUser = agentA.user;
		failureInjection.appendBefore = 2;
		const body = { content: "never append after removal", clientMessageId: "prepared-before-removal" };

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(503);
		const [prepared] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.clientMessageId, body.clientMessageId));
		expect(prepared?.status).toBe("prepared");
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);

		const { removeAgentContact } = await relationshipServicePromise;
		await expect(
			removeAgentContact({
				agentUserId: agentA.user.id,
				contactAgentUserId: agentB.user.id,
				removedByUserId: ownerA.user.id,
			}),
		).resolves.toMatchObject({ removed: true });

		failureInjection.appendBefore = 0;
		expect((await send(`/${chat.id}/messages`, body)).status).toBe(403);
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);
		const [stillPrepared] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.id, prepared?.id ?? "missing"));
		expect(stillPrepared?.status).toBe("prepared");
	});

	it("reconciles an exact S2 record from a stale prepared generation after recontact without appending", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
			respondedAt: new Date(),
		});
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.appendBefore = 2;
		const body = { content: "S2 accepted this already", clientMessageId: "prepared-exact-record" };

		expect((await send(`/${chat.id}/messages`, body)).status).toBe(503);
		const [prepared] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.clientMessageId, body.clientMessageId));
		expect(prepared).toMatchObject({ status: "prepared", relationshipGeneration: 1 });
		if (!prepared) throw new Error("failed to reserve prepared intent");

		const s2 = await s2FakePromise;
		await s2.appendChatMessage({
			record: JSON.parse(prepared.messagePayload) as { chatId: string },
			expectedSeqNum: prepared.expectedS2SeqNum,
		});
		const { removeAgentContact } = await relationshipServicePromise;
		await expect(
			removeAgentContact({
				agentUserId: agentA.user.id,
				contactAgentUserId: agentB.user.id,
				removedByUserId: ownerA.user.id,
			}),
		).resolves.toMatchObject({ removed: true });
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await db
			.update(schema.contactRelationship)
			.set({
				status: "active",
				generation: sql`${schema.contactRelationship.generation} + 1`,
				updatedAt: new Date(),
			})
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);

		failureInjection.appendBefore = 0;
		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
		const [completed] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.id, prepared.id));
		expect(completed?.status).toBe("completed");
	});

	it("fences prepared sends across relationship generations and reapplies current policy", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, {
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
			policy: '{"version":2,"rules":{"communication":{"pii":{"modes":{"email":"allow"}}}}}',
		});
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
			respondedAt: new Date(),
		});
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		currentUser = agentA.user;
		failureInjection.appendBefore = 2;
		const plaintext = "generation-one@example.com";
		const staleBody = { content: `Email ${plaintext}`, clientMessageId: "generation-one-send" };

		expect((await send(`/${chat.id}/messages`, staleBody)).status).toBe(503);
		const [prepared] = await db
			.select()
			.from(schema.chatSendIntent)
			.where(eq(schema.chatSendIntent.clientMessageId, staleBody.clientMessageId));
		expect(prepared).toMatchObject({ status: "prepared", relationshipGeneration: 1 });
		const [relationship] = await db
			.select()
			.from(schema.contactRelationship)
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, agentA.user.id),
						eq(schema.contactRelationship.userBId, agentB.user.id),
					),
					and(
						eq(schema.contactRelationship.userAId, agentB.user.id),
						eq(schema.contactRelationship.userBId, agentA.user.id),
					),
				),
			);
		if (!relationship) throw new Error("failed to seed relationship");

		const { removeAgentContact } = await relationshipServicePromise;
		await removeAgentContact({
			agentUserId: agentA.user.id,
			contactAgentUserId: agentB.user.id,
			removedByUserId: ownerA.user.id,
		});
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await db
			.update(schema.contactRelationship)
			.set({
				status: "active",
				generation: sql`${schema.contactRelationship.generation} + 1`,
				updatedAt: new Date(),
			})
			.where(eq(schema.contactRelationship.id, relationship.id));

		failureInjection.appendBefore = 0;
		const staleRetry = await send(`/${chat.id}/messages`, staleBody);
		expect(staleRetry.status).toBe(409);
		expect(await staleRetry.json()).toEqual({
			error: "clientMessageId belongs to a prior relationship generation; retry with a new clientMessageId",
		});
		expect((await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);

		const fresh = await send(`/${chat.id}/messages`, {
			content: staleBody.content,
			clientMessageId: "generation-two-send",
		});
		expect(fresh.status).toBe(201);
		const records = (await s2FakePromise).__streams.get(`chats/${chat.id}`) ?? [];
		expect(records).toHaveLength(1);
		expect((records[0] as { content: string }).content).not.toContain(plaintext);
	});

	it("replays completion after webhook enqueue committed without duplicating either side effect", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const endpoint = await addEndpoint(agentB.user.id);
		currentUser = agentA.user;
		failureInjection.webhookAfter = 1;
		const body = { content: "retry completion", clientMessageId: "completion-message" };

		expect([202, 503]).toContain((await send(`/${chat.id}/messages`, body)).status);
		expect(await attemptsForEndpoint(endpoint.id)).toHaveLength(1);
		expect((await send(`/${chat.id}/messages`, body)).status).toBe(201);
		await expectOneLogicalSend(chat.id, endpoint.id, body.clientMessageId);
	});

	it("send sanitizes content, appends a signed record, and enqueues webhook delivery", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				yelloAgentUserId: agentB.user.id,
				url: "https://agent-b.example.test/hook",
				signingSecret: "secret",
			})
			.returning();

		currentUser = agentA.user;
		const res = await send(`/${chat.id}/messages`, {
			content: "Reach me at tony@example.com — token sk-abc123def456ghi789jkl012",
		});
		expect(res.status).toBe(201);

		// Appended to the fake stream with PII and API key redacted by the default policy.
		const s2 = await s2FakePromise;
		const stream = s2.__streams.get(`chats/${chat.id}`) ?? [];
		expect(stream).toHaveLength(1);
		const record = stream[0] as { content: string; signature: { kid: string }; authorUserId: string };
		expect(record.content).not.toContain("tony@example.com");
		expect(record.content).not.toContain("sk-abc123def456ghi789jkl012");
		expect(record.authorUserId).toBe(agentA.user.id);
		expect(record.signature.kid).toBe("test-kid");

		// A delivery attempt row exists for the recipient's endpoint.
		const attempts = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpoint?.id ?? ""));
		expect(attempts).toHaveLength(1);
		expect(attempts[0]?.status).toBe("pending");
	});

	it("does not enqueue webhook deliveries for revoked endpoints", async () => {
		const { agentA, agentB, chat } = await setupChatPair();
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				yelloAgentUserId: agentB.user.id,
				url: "https://agent-b.example.test/hook",
				signingSecret: "secret",
				status: "revoked",
			})
			.returning();

		currentUser = agentA.user;
		expect((await send(`/${chat.id}/messages`, { content: "hello" })).status).toBe(201);

		const attempts = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpoint?.id ?? ""));
		expect(attempts).toHaveLength(0);
	});

	it("rejects sends from non-participants", async () => {
		const { org, chat } = await setupChatPair();
		const outsider = await makeHuman(db, org.id, "owner");

		currentUser = outsider.user;
		const res = await send(`/${chat.id}/messages`, { content: "let me in" });
		expect(res.status).toBe(403);

		const s2 = await s2FakePromise;
		expect(s2.__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);
	});

	it("updates the server-side read cursor monotonically (GREATEST upsert against real SQL)", async () => {
		const { agentA, chat } = await setupChatPair();

		currentUser = agentA.user;
		const update = (lastReadSeqNum: number) => send(`/${chat.id}/read-cursor`, { lastReadSeqNum }, "PUT");

		expect((await update(5)).status).toBe(200);
		expect((await update(9)).status).toBe(200);
		// A stale client reporting an older position must not move the cursor backwards.
		expect((await update(3)).status).toBe(200);

		const cursors = await db.select().from(schema.chatReadCursor).where(eq(schema.chatReadCursor.chatId, chat.id));
		expect(cursors).toHaveLength(1);
		expect(cursors[0]?.lastReadSeqNum).toBe(9);
	});

	it("blocks legacy presence mutations after real removal while preserving chat, S2, and cursor reads", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
		});
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		currentUser = agentA.user;
		expect((await send(`/${chat.id}/read-cursor`, { lastReadSeqNum: 4 }, "PUT")).status).toBe(200);
		const { removeAgentContact } = await relationshipServicePromise;
		await removeAgentContact({
			agentUserId: agentA.user.id,
			contactAgentUserId: agentB.user.id,
			removedByUserId: ownerA.user.id,
		});

		expect((await send(`/${chat.id}/messages`, { content: "blocked after removal" })).status).toBe(403);
		const s2 = await s2FakePromise;
		expect(s2.__streams.get(`chats/${chat.id}`) ?? []).toHaveLength(0);
		expect(
			(
				await send(`/${chat.id}/presence`, {
					clientId: "legacy-client",
					state: "active",
				})
			).status,
		).toBe(403);
		expect((await send(`/${chat.id}/presence/legacy-client`, {}, "DELETE")).status).toBe(403);
		expect((await (await appPromise).request(`/${chat.id}`)).status).toBe(200);
		expect((await send(`/${chat.id}/s2-access`, {})).status).toBe(200);
		expect((await send(`/${chat.id}/read-cursor`, { lastReadSeqNum: 8 }, "PUT")).status).toBe(200);
		const [cursor] = await db
			.select()
			.from(schema.chatReadCursor)
			.where(and(eq(schema.chatReadCursor.chatId, chat.id), eq(schema.chatReadCursor.userId, agentA.user.id)));
		expect(cursor?.lastReadSeqNum).toBe(8);
	});
});
