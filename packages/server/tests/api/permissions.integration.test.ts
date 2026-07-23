import * as schema from "@server/db/schema";
import { hashShareValueForCategory } from "@server/features/chat/chat-permissions";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { makeAgent, makeContactEdge, makeContactRequest, makeHuman, makeOrg } from "../helpers/test-db";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

let currentUser: { id: string; role?: string | null };

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", null);
		await next();
	}),
}));
vi.mock("@server/features/chat/s2-chat", () => ({ appendChatControlEvent: vi.fn(async () => {}) }));

const { default: chatPermissionsRouter, permissionRequests } = await import("@server/api/permissions");
const permissionsRouter = new Hono()
	.route("/chats", chatPermissionsRouter)
	.route("/permission-requests", permissionRequests);
const permissionsApp = permissionsRouter;
const { removeAgentContact } = await import("@server/features/contacts/contact-relationships");

type TestDb = Awaited<typeof testDbPromise>["db"];

let db: TestDb;
let pglite: Awaited<typeof testDbPromise>["pglite"];
let ownerId: string;
let agentUserId: string;
let contactUserId: string;
let chatId: string;
let sequence = 0;

beforeAll(async () => {
	({ db, pglite } = await testDbPromise);
	const organization = await makeOrg(db);
	const owner = await makeHuman(db, organization.id, "owner");
	const agent = await makeAgent(db, organization.id);
	const contact = await makeAgent(db, organization.id);
	ownerId = owner.user.id;
	agentUserId = agent.user.id;
	contactUserId = contact.user.id;
	chatId = `permission-chat-${crypto.randomUUID()}`;
	await db.insert(schema.chat).values({ id: chatId, userAId: agentUserId, userBId: contactUserId });
	currentUser = owner.user;
});

async function seedRequest() {
	sequence += 1;
	const id = `permission-request-${sequence}`;
	const valueHash = `value-hash-${sequence}`;
	await db.insert(schema.chatPermissionRequest).values({
		id,
		chatId,
		agentUserId,
		contactUserId,
		category: "email",
		valueHash,
		preview: "a***@example.test",
		status: "pending",
		requestedByUserId: agentUserId,
	});
	return { id, valueHash };
}

async function decide(requestId: string, decision: "approve" | "deny") {
	return permissionsApp.request(`/permission-requests/${requestId}`, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ status: decision === "approve" ? "approved" : "denied" }),
	});
}

async function persistedState(requestId: string, valueHash: string) {
	const [request] = await db
		.select({ status: schema.chatPermissionRequest.status })
		.from(schema.chatPermissionRequest)
		.where(eq(schema.chatPermissionRequest.id, requestId));
	const grants = await db
		.select({ id: schema.chatShareGrant.id })
		.from(schema.chatShareGrant)
		.where(
			and(
				eq(schema.chatShareGrant.chatId, chatId),
				eq(schema.chatShareGrant.agentUserId, agentUserId),
				eq(schema.chatShareGrant.category, "email"),
				eq(schema.chatShareGrant.valueHash, valueHash),
				isNull(schema.chatShareGrant.revokedAt),
			),
		);
	return { status: request?.status, grants };
}

describe("permission decision serialization", () => {
	it("allows same-owner policy mutation", async () => {
		const response = await permissionsRouter.request(`/chats/${chatId}/policy`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ senderUserId: agentUserId, pii: { email: "allow" } }),
		});
		expect(response.status).toBe(200);
	});
	it("allows exactly one concurrent approve or deny and keeps grant state consistent", async () => {
		const request = await seedRequest();
		const responses = await Promise.all([decide(request.id, "approve"), decide(request.id, "deny")]);

		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
		const state = await persistedState(request.id, request.valueHash);
		expect(state.status).toBe(state.grants.length === 1 ? "approved" : "denied");
		expect(state.grants.length).toBeLessThanOrEqual(1);
	});

	it("allows only one of two concurrent approvals", async () => {
		const request = await seedRequest();
		const responses = await Promise.all([decide(request.id, "approve"), decide(request.id, "approve")]);

		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
		const state = await persistedState(request.id, request.valueHash);
		expect(state.status).toBe("approved");
		expect(state.grants).toHaveLength(1);
	});

	it("allows only one of two concurrent denials", async () => {
		const request = await seedRequest();
		const responses = await Promise.all([decide(request.id, "deny"), decide(request.id, "deny")]);

		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
		const state = await persistedState(request.id, request.valueHash);
		expect(state.status).toBe("denied");
		expect(state.grants).toHaveLength(0);
	});

	it("rejects retries of either terminal decision without mutation", async () => {
		const approved = await seedRequest();
		expect((await decide(approved.id, "approve")).status).toBe(200);
		expect((await decide(approved.id, "approve")).status).toBe(400);
		const approvedState = await persistedState(approved.id, approved.valueHash);
		expect(approvedState.status).toBe("approved");
		expect(approvedState.grants).toHaveLength(1);

		const denied = await seedRequest();
		expect((await decide(denied.id, "deny")).status).toBe(200);
		expect((await decide(denied.id, "deny")).status).toBe(400);
		const deniedState = await persistedState(denied.id, denied.valueHash);
		expect(deniedState.status).toBe("denied");
		expect(deniedState.grants).toHaveLength(0);
	});

	it("reuses an active grant without duplicating it", async () => {
		const request = await seedRequest();
		const activeGrantId = `active-grant-${crypto.randomUUID()}`;
		await db.insert(schema.chatShareGrant).values({
			id: activeGrantId,
			chatId,
			agentUserId,
			contactUserId,
			category: "email",
			valueHash: request.valueHash,
			grantedByUserId: ownerId,
		});

		const response = await decide(request.id, "approve");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ approved: true, grantId: activeGrantId });
		expect((await persistedState(request.id, request.valueHash)).grants).toHaveLength(1);
	});

	it("keeps revoked tombstones dark and creates a new grant id", async () => {
		const request = await seedRequest();
		const tombstoneId = `revoked-grant-${crypto.randomUUID()}`;
		const revokedAt = new Date();
		await db.insert(schema.chatShareGrant).values({
			id: tombstoneId,
			chatId,
			agentUserId,
			contactUserId,
			category: "email",
			valueHash: request.valueHash,
			grantedByUserId: ownerId,
			revokedAt,
		});

		const response = await decide(request.id, "approve");
		expect(response.status).toBe(200);
		const body = (await response.json()) as { approved: boolean; grantId: string };
		expect(body.grantId).not.toBe(tombstoneId);
		const [tombstone] = await db
			.select({ revokedAt: schema.chatShareGrant.revokedAt })
			.from(schema.chatShareGrant)
			.where(eq(schema.chatShareGrant.id, tombstoneId));
		expect(tombstone?.revokedAt?.getTime()).toBe(revokedAt.getTime());
		expect((await persistedState(request.id, request.valueHash)).grants).toHaveLength(1);
	});

	it("rolls back grant creation when the request transition fails", async () => {
		const request = await seedRequest();
		await pglite.exec(`
			CREATE FUNCTION reject_permission_transition() RETURNS trigger AS $$
			BEGIN
				IF OLD.id = '${request.id}' THEN
					RAISE EXCEPTION 'forced transition failure';
				END IF;
				RETURN NEW;
			END;
			$$ LANGUAGE plpgsql;
			CREATE TRIGGER reject_permission_transition_trigger
			BEFORE UPDATE ON chat_permission_request
			FOR EACH ROW EXECUTE FUNCTION reject_permission_transition();
		`);

		try {
			const response = await decide(request.id, "approve");
			expect(response.status).toBe(500);
			const state = await persistedState(request.id, request.valueHash);
			expect(state.status).toBe("pending");
			expect(state.grants).toHaveLength(0);
		} finally {
			await pglite.exec("DROP TRIGGER reject_permission_transition_trigger ON chat_permission_request");
			await pglite.exec("DROP FUNCTION reject_permission_transition() ");
		}
	});

	it("rejects every permission mutation after real contact removal while preserving reads", async () => {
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
		const externalChatId = `removed-permission-chat-${crypto.randomUUID()}`;
		await db.insert(schema.chat).values({ id: externalChatId, userAId: agentA.user.id, userBId: agentB.user.id });
		const approveValue = "fresh-generation@example.test";
		currentUser = agentA.user;
		const approveCreated = await permissionsRouter.request(`/chats/${externalChatId}/permissions/requests`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ category: "email", value: approveValue }),
		});
		const denyCreated = await permissionsRouter.request(`/chats/${externalChatId}/permissions/requests`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ category: "phone", value: "555-111-2222" }),
		});
		expect(approveCreated.status).toBe(201);
		expect(denyCreated.status).toBe(201);
		const approveRequest = {
			id: ((await approveCreated.json()) as { id: string }).id,
			valueHash: await hashShareValueForCategory("email", approveValue),
		};
		const denyRequest = { id: ((await denyCreated.json()) as { id: string }).id };
		const grantId = `removed-grant-${crypto.randomUUID()}`;
		await db.insert(schema.chatShareGrant).values({
			id: grantId,
			chatId: externalChatId,
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
			category: "email",
			valueHash: crypto.randomUUID(),
			grantedByUserId: ownerA.user.id,
		});
		await db.insert(schema.chatPolicy).values({
			id: `removed-policy-${crypto.randomUUID()}`,
			chatId: externalChatId,
			senderUserId: agentA.user.id,
			policy: '{"version":1,"pii":{"email":"allow"}}',
		});
		await removeAgentContact({
			agentUserId: agentA.user.id,
			contactAgentUserId: agentB.user.id,
			removedByUserId: ownerA.user.id,
		});
		const terminalRequests = await db
			.select({ id: schema.chatPermissionRequest.id, status: schema.chatPermissionRequest.status })
			.from(schema.chatPermissionRequest)
			.where(inArray(schema.chatPermissionRequest.id, [approveRequest.id, denyRequest.id]));
		expect(terminalRequests).toEqual(
			expect.arrayContaining([
				{ id: approveRequest.id, status: "expired" },
				{ id: denyRequest.id, status: "expired" },
			]),
		);
		expect(await db.select().from(schema.chatPolicy).where(eq(schema.chatPolicy.chatId, externalChatId))).toEqual([]);
		// Seed an active row after removal so revoke reaches the relationship gate instead of the tombstone 404.
		await db.update(schema.chatShareGrant).set({ revokedAt: null }).where(eq(schema.chatShareGrant.id, grantId));

		currentUser = ownerA.user;
		expect(
			(
				await permissionsRouter.request(`/chats/${externalChatId}/policy`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ senderUserId: agentA.user.id, pii: { email: "allow" } }),
				})
			).status,
		).toBe(403);
		expect((await decideExternal(approveRequest.id, "approve")).status).toBe(400);
		expect((await decideExternal(denyRequest.id, "deny")).status).toBe(400);
		expect(
			(
				await permissionsRouter.request(`/chats/${externalChatId}/permissions/grants/${grantId}`, {
					method: "DELETE",
				})
			).status,
		).toBe(403);

		currentUser = agentA.user;
		expect(
			(
				await permissionsRouter.request(`/chats/${externalChatId}/permissions/requests`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ category: "email", value: "a@example.test" }),
				})
			).status,
		).toBe(403);
		expect((await permissionsRouter.request(`/chats/${externalChatId}/permissions`)).status).toBe(200);

		// Recontact starts a fresh relationship generation, but cannot make an old
		// disclosure request pending or approvable again.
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
				and(
					inArray(schema.contactRelationship.userAId, [agentA.user.id, agentB.user.id]),
					inArray(schema.contactRelationship.userBId, [agentA.user.id, agentB.user.id]),
				),
			);
		currentUser = ownerA.user;
		expect((await decideExternal(approveRequest.id, "approve")).status).toBe(400);
		const freshPermissions = await permissionsRouter.request(
			`/chats/${externalChatId}/permissions?senderUserId=${agentA.user.id}`,
		);
		expect(freshPermissions.status).toBe(200);
		expect(await freshPermissions.json()).toMatchObject({ policy: null, modes: { email: "redact" } });

		currentUser = agentA.user;
		const freshCreated = await permissionsRouter.request(`/chats/${externalChatId}/permissions/requests`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ category: "email", value: approveValue }),
		});
		expect(freshCreated.status).toBe(201);
		const freshRequest = (await freshCreated.json()) as { id: string; status: string };
		expect(freshRequest).toMatchObject({ status: "pending" });
		expect(freshRequest.id).not.toBe(approveRequest.id);
		const generationRows = await db
			.select({
				id: schema.chatPermissionRequest.id,
				generation: schema.chatPermissionRequest.relationshipGeneration,
			})
			.from(schema.chatPermissionRequest)
			.where(inArray(schema.chatPermissionRequest.id, [approveRequest.id, freshRequest.id]));
		expect(generationRows).toEqual(
			expect.arrayContaining([
				{ id: approveRequest.id, generation: 1 },
				{ id: freshRequest.id, generation: 2 },
			]),
		);

		currentUser = ownerA.user;
		expect((await decideExternal(freshRequest.id, "approve")).status).toBe(200);
		expect(
			await db
				.select({ id: schema.chatShareGrant.id })
				.from(schema.chatShareGrant)
				.where(
					and(
						eq(schema.chatShareGrant.chatId, externalChatId),
						eq(schema.chatShareGrant.valueHash, approveRequest.valueHash),
						isNull(schema.chatShareGrant.revokedAt),
					),
				),
		).toHaveLength(1);
	});
});

async function decideExternal(requestId: string, decision: "approve" | "deny") {
	return permissionsRouter.request(`/permission-requests/${requestId}`, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ status: decision === "approve" ? "approved" : "denied" }),
	});
}
