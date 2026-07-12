import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { makeAgent, makeHuman, makeOrg, makeUser } from "../helpers/test-db";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

let currentUser: { id: string; role?: string | null };

vi.mock("@/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", null);
		await next();
	}),
}));
vi.mock("@/lib/s2-chat", () => ({ appendChatControlEvent: vi.fn(async () => {}) }));

const { default: permissionsRouter } = await import("@/api/permissions");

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
	const contact = await makeUser(db);
	ownerId = owner.user.id;
	agentUserId = agent.user.id;
	contactUserId = contact.id;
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
	return permissionsRouter.request(`/permissions/requests/${requestId}/${decision}`, { method: "POST" });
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
});
