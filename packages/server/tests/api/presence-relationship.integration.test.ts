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
vi.mock("@server/features/auth/auth", () => {
	const install = async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		const agentSession = { agent: { id: `runtime:${currentUser.id}`, capabilityGrants: [] } };
		c.set("actor", {
			type: "agent",
			agent: currentUser,
			agentSession,
			runtimeLinkId: "runtime-link-1",
		});
		c.set("user", null);
		c.set("session", null);
		c.set("agent", currentUser);
		c.set("agentSession", agentSession);
		c.set("runtimeLinkId", "runtime-link-1");
		await next();
	};
	return {
		agentSessionHasCapability: vi.fn(() => true),
		requireAuth: vi.fn(install),
		requireHuman: vi.fn(install),
		requireAgent: vi.fn(install),
	};
});
vi.mock("@server/features/presence/presence", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@server/features/presence/presence")>();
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
	let agentId: string;
	let peerUserId: string;

	beforeAll(async () => {
		const { db } = await testDbPromise;
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const ownerA = await makeHuman(db, orgA.id, "owner");
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		agentId = agentA.agent.id;
		peerUserId = agentB.agent.id;
		await makeContactEdge(db, { agentId, contactAgentId: peerUserId });
		await makeContactEdge(db, { agentId: peerUserId, contactAgentId: agentId });
		await makeContactRequest(db, {
			sourceAgentId: agentId,
			targetAgentId: peerUserId,
			status: "accepted",
		});
		chatId = crypto.randomUUID();
		await db.insert(schema.chat).values({ id: chatId, agentAId: agentId, agentBId: peerUserId });
		const { removeAgentContact } = await relationshipServicePromise;
		await removeAgentContact({
			agentId,
			contactAgentId: peerUserId,
			removedByUserId: ownerA.user.id,
		});
		currentUser = agentA.agent;
		presenceWrites.payload = {
			sessionId: "lease-session",
			userId: agentId,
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
