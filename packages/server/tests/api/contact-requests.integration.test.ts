import * as schema from "@server/db/schema";
import { resolveDirectorySource, searchDirectoryAgents } from "@server/infra/search";
import { and, eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	makeAgent,
	makeContactEdge,
	makeContactRequest,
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

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAgentCapability: vi.fn(() => null),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", null);
		await next();
	}),
}));

const appPromise = import("@server/api/contact-requests").then((m) => m.default);

async function post(path: string, body?: unknown) {
	const app = await appPromise;
	const transition = path.match(/^\/([^/]+)\/(approve-send|deny-send|accept|reject)$/);
	const statusByAction = {
		"approve-send": "approved",
		"deny-send": "denied",
		accept: "accepted",
		reject: "rejected",
	} as const;
	const requestPath = transition ? `/${transition[1]}` : path;
	const requestBody = transition
		? {
				...(body && typeof body === "object" ? body : {}),
				status: statusByAction[transition[2] as keyof typeof statusByAction],
			}
		: body;
	return app.request(requestPath, {
		method: transition ? "PATCH" : "POST",
		headers: { "content-type": "application/json" },
		...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
	});
}

async function get(path: string) {
	const app = await appPromise;
	return app.request(path);
}

async function remove(path: string) {
	const app = await appPromise;
	return app.request(path, { method: "DELETE" });
}

describe("contact requests (integration)", () => {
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

	async function listDirectoryAgentIds(sourceAgentUserId: string) {
		const source = await resolveDirectorySource(sourceAgentUserId);
		if (!source) throw new Error("expected directory source fixture");
		const result = await searchDirectoryAgents({
			cursor: null,
			limit: 100,
			q: null,
			source,
			sourceAgentUserId,
			viewer: `test:${sourceAgentUserId}`,
		});
		return new Set(result.data.map((agent) => agent.userId));
	}

	it("supports aggregate and explicit human list scopes without mixing their metadata", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const agentA1 = await makeAgent(db, orgA.id);
		const agentA2 = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const humanA = await makeHuman(db, orgA.id, "owner");
		await makeContactRequest(db, {
			sourceAgentUserId: agentA1.user.id,
			targetAgentUserId: agentB.user.id,
		});
		await makeContactRequest(db, {
			sourceAgentUserId: agentA2.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = humanA.user;
		const aggregate = await get("/?direction=outgoing");
		expect(aggregate.status).toBe(200);
		const aggregateBody = await aggregate.json();
		expect(aggregateBody.data).toHaveLength(2);
		expect(aggregateBody.pagination).toEqual({ page: 1, pageSize: 20, total: 2, totalPages: 1 });
		expect(aggregateBody.scope.type).toBe("managed_agents");
		expect(new Set(aggregateBody.scope.agentUserIds)).toEqual(new Set([agentA1.user.id, agentA2.user.id]));

		const scoped = await get(`/?agentUserId=${agentA1.user.id}&direction=outgoing`);
		expect(scoped.status).toBe(200);
		const scopedBody = await scoped.json();
		expect(scopedBody.data).toHaveLength(1);
		expect(scopedBody.data[0].sourceAgent.userId).toBe(agentA1.user.id);
		expect(scopedBody.pagination).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
		expect(scopedBody.scope).toEqual({ type: "agent", agentUserId: agentA1.user.id });

		const forbidden = await get(`/?agentUserId=${agentB.user.id}&direction=outgoing`);
		expect(forbidden.status).toBe(403);
	});

	it("never discloses pending_approval to the recipient but exposes removed history", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const removedAt = new Date("2026-07-14T12:00:00.000Z");
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "removed",
			removedAt,
			removedByUserId: humanB.user.id,
		});
		await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanB.user;
		const response = await get(`/?agentUserId=${agentB.user.id}&direction=incoming`);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.data.map((request: { status: string }) => request.status)).toEqual(["removed"]);
		expect(body.data[0].removedAt).toBe(removedAt.toISOString());
		expect(body.pagination).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
		expect(body.scope).toEqual({ type: "agent", agentUserId: agentB.user.id });
		expect(body.data[0]).not.toHaveProperty("removedByUserId");
	});

	it("uses the same private-agent visibility cases as directory search", async () => {
		const orgA = await makeOrg(db);
		const orgB = await makeOrg(db);
		const source = await makeAgent(db, orgA.id);
		const target = await makeAgent(db, orgB.id, { isPublic: false });
		const humanA = await makeHuman(db, orgA.id, "owner");

		currentUser = humanA.user;
		const hiddenDirectory = await listDirectoryAgentIds(source.user.id);
		expect(hiddenDirectory.has(target.user.id)).toBe(false);
		const hiddenRequest = await post("/", {
			sourceAgentUserId: source.user.id,
			targetAgentUserId: target.user.id,
		});
		expect(hiddenRequest.status).toBe(404);
		expect(await hiddenRequest.json()).toEqual({ error: "Agent not found" });

		await db.insert(schema.agentVisibilityGrant).values({
			id: crypto.randomUUID(),
			agentUserId: target.user.id,
			audienceOrgId: orgA.id,
			grantedByUserId: humanA.user.id,
		});
		const visibleDirectory = await listDirectoryAgentIds(source.user.id);
		expect(visibleDirectory.has(target.user.id)).toBe(true);
		expect(
			(
				await post("/", {
					sourceAgentUserId: source.user.id,
					targetAgentUserId: target.user.id,
				})
			).status,
		).toBe(201);
	});

	it("accept writes status and both directional contact edges atomically", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: request.id, status: "accepted" });

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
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
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(200);

		const again = await post(`/${request.id}/accept`);
		expect(again.status).toBe(400);
		expect(await again.json()).toEqual({ error: "Contact request has already been responded to" });
	});

	it("accept survives a pre-existing contact edge (idempotent against the unique index)", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		await makeContactEdge(db, {
			agentUserId: agentA.user.id,
			contactUserId: agentB.user.id,
		});
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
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

	it("recipient cannot discover or accept a request that is still pending source approval", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanB.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Contact request not found" });
		const rejectResponse = await post(`/${request.id}/reject`);
		expect(rejectResponse.status).toBe(404);
		expect(await rejectResponse.json()).toEqual({ error: "Contact request not found" });

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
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
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = outsider.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(403);

		currentUser = memberOfB.user;
		expect((await post(`/${request.id}/accept`)).status).toBe(403);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("pending");
	});

	it("recipient org admins can accept", async () => {
		const { orgB, agentA, agentB } = await setupCrossOrgPair();
		const adminB = await makeHuman(db, orgB.id, "admin");
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = adminB.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("accepted");
	});

	it("recipient personal owners can accept", async () => {
		const org = await makeOrg(db);
		const sourceOwner = await makeHuman(db, org.id, "owner");
		const recipientOwner = await makeHuman(db, org.id, "owner");
		const agentA = await makePersonalAgent(db, sourceOwner.user.id);
		const agentB = await makePersonalAgent(db, recipientOwner.user.id);
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = recipientOwner.user;
		const res = await post(`/${request.id}/accept`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("accepted");
	});

	it("approve-send moves an agent-created request from pending_approval to pending", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
			createdByUserId: agentA.user.id,
		});

		currentUser = humanA.user;
		const res = await post(`/${request.id}/approve-send`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: request.id, status: "approved" });

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("pending");
		expect(stored?.sendApprovedByUserId).toBe(humanA.user.id);
		expect(stored?.sendApprovedAt).toBeInstanceOf(Date);
	});

	it("source org admins can approve-send", async () => {
		const { orgA, agentA, agentB } = await setupCrossOrgPair();
		const adminA = await makeHuman(db, orgA.id, "admin");
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
			createdByUserId: agentA.user.id,
		});

		currentUser = adminA.user;
		const res = await post(`/${request.id}/approve-send`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("pending");
		expect(stored?.sendApprovedByUserId).toBe(adminA.user.id);
	});

	it("source personal owners can approve-send", async () => {
		const org = await makeOrg(db);
		const sourceOwner = await makeHuman(db, org.id, "owner");
		const recipientOwner = await makeHuman(db, org.id, "owner");
		const agentA = await makePersonalAgent(db, sourceOwner.user.id);
		const agentB = await makePersonalAgent(db, recipientOwner.user.id);
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
			createdByUserId: agentA.user.id,
		});

		currentUser = sourceOwner.user;
		const res = await post(`/${request.id}/approve-send`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("pending");
		expect(stored?.sendApprovedByUserId).toBe(sourceOwner.user.id);
	});

	it("deny-send marks the request denied with timestamps", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanA.user;
		const res = await post(`/${request.id}/deny-send`);
		expect(res.status).toBe(200);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(stored?.status).toBe("denied");
		expect(stored?.deniedAt).toBeInstanceOf(Date);
		expect(stored?.respondedAt).toBeInstanceOf(Date);
	});

	it("allows exactly one concurrent approve-send or deny-send transition", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "pending_approval",
		});

		currentUser = humanA.user;
		const responses = await Promise.all([post(`/${request.id}/approve-send`), post(`/${request.id}/deny-send`)]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
		expect(["pending", "denied"]).toContain(stored?.status);
	});

	it("allows exactly one concurrent accept or reject and keeps contacts consistent", async () => {
		const { agentA, agentB, humanB } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});

		currentUser = humanB.user;
		const responses = await Promise.all([post(`/${request.id}/accept`), post(`/${request.id}/reject`)]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);

		const [stored] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id));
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
		const body = { sourceAgentUserId: agentA.user.id, targetAgentUserId: agentB.user.id };

		const responses = await Promise.all([post("/", body), post("/", body)]);
		expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);

		const requests = await db
			.select()
			.from(schema.contactRequest)
			.where(eq(schema.contactRequest.sourceAgentUserId, agentA.user.id));
		expect(requests).toHaveLength(1);
	});

	it("allows exactly one opposite-direction concurrent request insert", async () => {
		const org = await makeOrg(db);
		const agentA = await makeAgent(db, org.id);
		const agentB = await makeAgent(db, org.id);
		const owner = await makeHuman(db, org.id, "owner");
		currentUser = owner.user;

		const responses = await Promise.all([
			post("/", { sourceAgentUserId: agentA.user.id, targetAgentUserId: agentB.user.id }),
			post("/", { sourceAgentUserId: agentB.user.id, targetAgentUserId: agentA.user.id }),
		]);
		expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);

		const requests = await db
			.select()
			.from(schema.contactRequest)
			.where(inArray(schema.contactRequest.sourceAgentUserId, [agentA.user.id, agentB.user.id]));
		expect(requests).toHaveLength(1);
	});

	it("allows a new request after rejected terminal history", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		await makeContactRequest(db, {
			sourceAgentUserId: agentB.user.id,
			targetAgentUserId: agentA.user.id,
			status: "rejected",
		});
		currentUser = humanA.user;

		const response = await post("/", { sourceAgentUserId: agentA.user.id, targetAgentUserId: agentB.user.id });
		expect(response.status).toBe(201);
	});

	it("allows a new request after removed terminal history", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		await makeContactRequest(db, {
			sourceAgentUserId: agentB.user.id,
			targetAgentUserId: agentA.user.id,
			status: "removed",
		});
		currentUser = humanA.user;

		const response = await post("/", {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});
		expect(response.status).toBe(201);
	});

	it("refuses to hard-delete accepted request history", async () => {
		const { agentA, agentB, humanA } = await setupCrossOrgPair();
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
			status: "accepted",
		});
		await makeContactEdge(db, { agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { agentUserId: agentB.user.id, contactUserId: agentA.user.id });

		currentUser = humanA.user;
		const response = await remove(`/${request.id}`);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "Accepted contact relationship history cannot be deleted" });
		expect(
			await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, request.id)),
		).toHaveLength(1);
		const contacts = await db
			.select()
			.from(schema.agentContact)
			.where(inArray(schema.agentContact.agentUserId, [agentA.user.id, agentB.user.id]));
		expect(contacts).toHaveLength(2);
	});
});
