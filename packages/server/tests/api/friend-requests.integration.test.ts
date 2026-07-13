import { and, eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import {
	makeAgent,
	makeContactEdge,
	makeFriendRequest,
	makeHuman,
	makeOrg,
	makePersonalAgent,
} from "../helpers/test-db";

// Real PGlite database seeded with the actual migrations; only auth is mocked.
const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

let currentUser: { id: string; role?: string | null } = { id: "unset" };

vi.mock("@/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAgentCapability: vi.fn(() => null),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", null);
		await next();
	}),
}));

const appPromise = import("@/api/friend-requests").then((m) => m.default);

async function post(path: string, body?: unknown) {
	const app = await appPromise;
	return app.request(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

describe("friend requests (integration)", () => {
	let db: Awaited<typeof testDbPromise>["db"];

	beforeEach(async () => {
		db = (await testDbPromise).db;
	});

	async function setupCrossOrgPair() {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const humanA = await makeHuman(db, orgA.id, "owner");
		const humanB = await makeHuman(db, orgB.id, "owner");
		return { orgA, orgB, agentA, agentB, humanA, humanB };
	}

	it("accept writes status and both directional contact edges atomically", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: true });

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("accepted");
		expect(stored?.respondedAt).toBeInstanceOf(Date);

		const sourceEdge = await db
			.select()
			.from(schema.agentContact)
			.where(eq(schema.agentContact.agentUserId, agentA.user.id));
		const recipientEdge = await db
			.select()
			.from(schema.agentContact)
			.where(eq(schema.agentContact.agentUserId, agentB.user.id));

		expect(sourceEdge).toHaveLength(1);
		expect(sourceEdge[0]?.contactUserId).toBe(agentB.user.id);
		expect(recipientEdge).toHaveLength(1);
		expect(recipientEdge[0]?.contactUserId).toBe(agentA.user.id);
	});

	it("accept is rejected once the request was already responded to", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(200);

		const again = await post(`/${request.id}/accept`);
		expect(again.status).toBe(400);
		expect(await again.json()).toEqual({ error: "Request has already been responded to" });
	});

	it("accept survives a pre-existing contact edge (idempotent against the unique index)", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		await makeContactEdge(db, {
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
		});
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(200);

		const sourceEdges = await db
			.select()
			.from(schema.agentContact)
			.where(
				and(
					eq(schema.agentContact.agentUserId, agentA.user.id),
					eq(schema.agentContact.contactUserId, agentB.user.id),
				),
			);
		expect(sourceEdges).toHaveLength(1);

		const recipientEdges = await db
			.select()
			.from(schema.agentContact)
			.where(eq(schema.agentContact.agentUserId, agentB.user.id));
		expect(recipientEdges).toHaveLength(1);
	});

	it("recipient cannot accept a request that is still pending source approval", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanB.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(400);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("pending_approval");
		const edges = await db
			.select()
			.from(schema.agentContact)
			.where(eq(schema.agentContact.agentUserId, agentA.user.id));
		expect(edges).toHaveLength(0);
	});

	it("only recipient-org admins can accept", async () => {
		const { orgA, orgB, agentA, agentB } = await setupCrossOrgPair();
		const outsider = await makeHuman(db, orgA.id, "owner"); // admin of the WRONG org
		const memberOfB = await makeHuman(db, orgB.id, "member"); // right org, not admin
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = outsider.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(403);

		currentUser = memberOfB.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(403);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("pending");
	});

	it("recipient org admins can accept", async () => {
		const { orgB, agentA, agentB } = await setupCrossOrgPair();
		const adminB = await makeHuman(db, orgB.id, "admin");
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = adminB.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("accepted");
	});

	it("recipient personal owners can accept", async () => {
		const org = await makeOrg(db);
		const sourceOwner = await makeHuman(db, org.id, "owner");
		const recipientOwner = await makeHuman(db, org.id, "owner");
		const agentA = await makePersonalAgent(db, sourceOwner.user.id);
		const agentB = await makePersonalAgent(db, recipientOwner.user.id);
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = recipientOwner.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("accepted");
	});

	it("approve-send moves an agent-created request from pending_approval to pending", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
			status: "pending_approval",
			createdByUserId: agentA.user.id,
		});

		currentUser = humanA.user;
		const res = await post(`/${request.id}/approve-send`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ approved: true });

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("pending");
		expect(stored?.sendApprovedByUserId).toBe(humanA.user.id);
		expect(stored?.sendApprovedAt).toBeInstanceOf(Date);
	});

	it("source org admins can approve-send", async () => {
		const { orgA, agentA, agentB } = await setupCrossOrgPair();
		const adminA = await makeHuman(db, orgA.id, "admin");
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
			status: "pending_approval",
			createdByUserId: agentA.user.id,
		});

		currentUser = adminA.user;
		const res = await post(`/${request.id}/approve-send`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("pending");
		expect(stored?.sendApprovedByUserId).toBe(adminA.user.id);
	});

	it("source personal owners can approve-send", async () => {
		const org = await makeOrg(db);
		const sourceOwner = await makeHuman(db, org.id, "owner");
		const recipientOwner = await makeHuman(db, org.id, "owner");
		const agentA = await makePersonalAgent(db, sourceOwner.user.id);
		const agentB = await makePersonalAgent(db, recipientOwner.user.id);
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
			status: "pending_approval",
			createdByUserId: agentA.user.id,
		});

		currentUser = sourceOwner.user;
		const res = await post(`/${request.id}/approve-send`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("pending");
		expect(stored?.sendApprovedByUserId).toBe(sourceOwner.user.id);
	});

	it("deny-send marks the request denied with timestamps", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanA.user;
		const res = await post(`/${request.id}/deny-send`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(stored?.status).toBe("denied");
		expect(stored?.deniedAt).toBeInstanceOf(Date);
		expect(stored?.respondedAt).toBeInstanceOf(Date);
	});

	it("allows exactly one concurrent approve-send or deny-send transition", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanA.user;
		const responses = await Promise.all([post(`/${request.id}/approve-send`), post(`/${request.id}/deny-send`)]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		expect(["pending", "denied"]).toContain(stored?.status);
	});

	it("allows exactly one concurrent accept or reject and keeps contacts consistent", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		const responses = await Promise.all([post(`/${request.id}/accept`), post(`/${request.id}/reject`)]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);

		const [stored] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, request.id));
		const contacts = await db
			.select()
			.from(schema.agentContact)
			.where(
				and(
					inArray(schema.agentContact.agentUserId, [agentA.user.id, agentB.user.id]),
					inArray(schema.agentContact.contactUserId, [agentA.user.id, agentB.user.id]),
				),
			);
		if (stored?.status === "accepted") {
			expect(contacts).toHaveLength(2);
		} else {
			expect(stored?.status).toBe("rejected");
			expect(contacts).toHaveLength(0);
		}
	});

	it("allows exactly one concurrent active request for an unordered pair", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		currentUser = humanA.user;
		const body = { fromAgentUserId: agentA.user.id, toAgentUserId: agentB.user.id };

		const responses = await Promise.all([post("/", body), post("/", body)]);
		expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);

		const requests = await db
			.select()
			.from(schema.friendRequest)
			.where(eq(schema.friendRequest.fromAgentUserId, agentA.user.id));
		expect(requests).toHaveLength(1);
	});

	it("allows a new request after rejected terminal history", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		await makeFriendRequest(db, {
			fromAgentUserId: agentB.user.id,
			toAgentUserId: agentA.user.id,
			status: "rejected",
		});
		currentUser = humanA.user;

		const response = await post("/", { fromAgentUserId: agentA.user.id, toAgentUserId: agentB.user.id });
		expect(response.status).toBe(201);
	});
});
