import * as schema from "@server/db/schema";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { makeAgent, makeContactEdge, makeContactRequest, makeHuman, makeOrg } from "../helpers/test-db";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});
const presenceWrites = vi.hoisted(() => ({
	create: vi.fn(async () => ({ sessionId: "created", token: "token", expiresAt: new Date().toISOString() })),
	upsert: vi.fn(async () => ({ token: "token", expiresAt: new Date().toISOString() })),
	delete: vi.fn(async () => undefined),
	payload: null as null | {
		sessionId: string;
		userId: string;
		kind: "agent";
		contextChatId: string;
		expiresAt: number;
		issuedAt: number;
	},
}));

let currentUser: { id: string; role?: string | null } = { id: "unset" };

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
vi.mock("@server/features/chat/presence", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@server/features/chat/presence")>();
	return {
		...actual,
		createPresenceSession: presenceWrites.create,
		upsertPresenceSession: presenceWrites.upsert,
		deletePresenceSession: presenceWrites.delete,
		verifyPresenceLeaseToken: vi.fn(() => presenceWrites.payload),
		shouldRotatePresenceLeaseToken: vi.fn(() => false),
	};
});

const routesPromise = import("@server/api/presence");
const relationshipServicePromise = import("@server/features/contacts/contact-relationships");

describe("presence relationship fencing (integration)", () => {
	let chatId: string;
	let agentUserId: string;
	let peerUserId: string;

	beforeAll(async () => {
		const { db } = await testDbPromise;
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		agentUserId = agentA.user.id;
		peerUserId = agentB.user.id;
		await makeContactEdge(db, { agentUserId, contactUserId: peerUserId });
		await makeContactEdge(db, { agentUserId: peerUserId, contactUserId: agentUserId });
		await makeContactRequest(db, {
			sourceAgentUserId: agentUserId,
			targetAgentUserId: peerUserId,
			status: "accepted",
		});
		chatId = crypto.randomUUID();
		await db.insert(schema.chat).values({ id: chatId, userAId: agentUserId, userBId: peerUserId });
		const { removeAgentContact } = await relationshipServicePromise;
		await removeAgentContact({
			agentUserId,
			contactAgentUserId: peerUserId,
			removedByUserId: ownerA.user.id,
		});
		currentUser = agentA.user;
		presenceWrites.payload = {
			sessionId: "lease-session",
			userId: agentUserId,
			kind: "agent",
			contextChatId: chatId,
			expiresAt: Date.now() + 60_000,
			issuedAt: Date.now(),
		};
	});

	it("rejects create, renew, and delete after real removal before presence-store writes", async () => {
		const { presenceAuthenticatedRoutes, presenceLeaseRoutes } = await routesPromise;
		const create = await presenceAuthenticatedRoutes.request("/sessions", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ state: "active", context: { chatId } }),
		});
		expect(create.status).toBe(403);

		const renew = await presenceLeaseRoutes.request("/sessions/lease-session", {
			method: "PUT",
			headers: { "content-type": "application/json", "x-presence-token": "token" },
			body: JSON.stringify({ state: "active", context: { chatId } }),
		});
		expect(renew.status).toBe(403);
		const cleared = await presenceLeaseRoutes.request("/sessions/lease-session", {
			method: "DELETE",
			headers: { "x-presence-token": "token" },
		});
		expect(cleared.status).toBe(403);
		expect(presenceWrites.create).not.toHaveBeenCalled();
		expect(presenceWrites.upsert).not.toHaveBeenCalled();
		expect(presenceWrites.delete).not.toHaveBeenCalled();
	});
});
