import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { uniqueViolation } from "../helpers/pg-errors";

type Actor = {
	user: { id: string } | null;
	agent: { id: string; capabilityGrants: Array<{ capability: string }> } | null;
};

let actor: Actor = { user: null, agent: null };

const listRow = {
	id: "request-1",
	reason: "let's collaborate",
	permissions: null,
	createdAt: new Date("2026-08-01T00:00:00.000Z"),
	sendApprovedAt: new Date("2026-08-01T01:00:00.000Z"),
	sendDeniedAt: null,
	acceptedAt: null,
	rejectedAt: null,
	source: {
		agentId: "agent-2",
		name: "Scout",
		username: "scout",
		description: "Researching the launch plan",
		image: null,
		ownerHandle: "bob",
		ownerName: "Bob",
	},
	target: {
		agentId: "agent-1",
		name: "Concierge",
		username: "concierge",
		description: "Coordinating customer requests",
		image: null,
		ownerHandle: "alice",
		ownerName: "Alice",
	},
};

const patchRow = {
	id: "request-1",
	fromAgentId: "agent-2",
	toAgentId: "agent-1",
	permissions: '{"version":2}',
	sendApprovedAt: new Date("2026-08-01T01:00:00.000Z"),
	acceptedAt: null,
	fromUserId: "owner-2",
	toUserId: "owner-1",
};

const withdrawRow = {
	id: "request-1",
	fromAgentId: "agent-2",
	acceptedAt: null as Date | null,
	fromUserId: "owner-2",
};

const createdRow = {
	id: "request-1",
	fromAgentId: "agent-2",
	toAgentId: "agent-1",
	reason: "let's collaborate",
	permissions: null,
	createdAt: new Date("2026-08-01T00:00:00.000Z"),
	sendApprovedAt: null as Date | null,
	sendDeniedAt: null,
	acceptedAt: null,
	rejectedAt: null,
};

// Awaited queries, routed by table + selected fields. The owned-agent-id
// subquery is only embedded via inArray and never resolves.
const listQuery = vi.fn(async (): Promise<Array<typeof listRow>> => [listRow]);
const sourceAgentQuery = vi.fn(
	async (): Promise<Array<{ id: string; name: string; userId: string | null }>> => [
		{ id: "agent-2", name: "Scout", userId: "owner-2" },
	],
);
const targetAgentQuery = vi.fn(
	async (): Promise<Array<{ id: string; name: string }>> => [{ id: "agent-1", name: "Concierge" }],
);
const existingContactQuery = vi.fn(async (): Promise<Array<{ id: string }>> => []);
const patchLookupQuery = vi.fn(async (): Promise<Array<typeof patchRow>> => [patchRow]);
const withdrawLookupQuery = vi.fn(async (): Promise<Array<typeof withdrawRow>> => [withdrawRow]);
const insertValues = vi.fn();
const insertQuery = vi.fn(async (): Promise<Array<typeof createdRow>> => [createdRow]);
const contactInsertValues = vi.fn();
const updateSet = vi.fn();
const updateQuery = vi.fn(async (): Promise<Array<{ id: string }>> => [{ id: "request-1" }]);
const deleteQuery = vi.fn(async () => []);

vi.mock("@server/db", async () => {
	const schema = await import("@server/db/schema");
	const select = (fields: Record<string, unknown>) => ({
		from(table: unknown) {
			const chain = {
				innerJoin: () => chain,
				leftJoin: () => chain,
				where: () => chain,
				orderBy: () => chain,
				offset: () => chain,
				limit: () => chain,
				getSQL: () => sql`1`,
				// biome-ignore lint/suspicious/noThenProperty: mimics Drizzle's awaitable query builder
				then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
					const result =
						table === schema.contactRequest
							? "source" in fields
								? listQuery()
								: "toUserId" in fields
									? patchLookupQuery()
									: withdrawLookupQuery()
							: table === schema.contact
								? existingContactQuery()
								: "userId" in fields
									? sourceAgentQuery()
									: targetAgentQuery();
					return result.then(resolve, reject);
				},
			};
			return chain;
		},
	});
	const insert = (_table: unknown) => ({
		values: (values: unknown) => ({
			returning: () => {
				insertValues(values);
				return insertQuery();
			},
			onConflictDoNothing: () => {
				contactInsertValues(values);
				return Promise.resolve([]);
			},
		}),
	});
	const update = () => ({
		set: (values: unknown) => ({
			where: () => ({
				returning: () => {
					updateSet(values);
					return updateQuery();
				},
			}),
		}),
	});
	const del = () => ({ where: () => deleteQuery() });
	const tx = { update, insert };
	const transaction = vi.fn(async (callback: (transactionDb: typeof tx) => Promise<unknown>) => callback(tx));
	return { db: { select, insert, update, delete: del, transaction } };
});

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	return {
		requireAuth: createMiddleware(async (c, next) => {
			if (!actor.user && !actor.agent) return c.json({ error: "Unauthorized" }, 401);
			c.set("user", actor.user);
			c.set("agent", actor.agent);
			await next();
		}),
		requireAgentCapability: (capability: string, allowHuman = true) =>
			createMiddleware(async (c, next) => {
				if (!actor.agent) {
					if (allowHuman) return next();
					return c.json({ error: "Unauthorized" }, 401);
				}
				if (!actor.agent.capabilityGrants.some((grant) => grant.capability === capability)) {
					return c.json({ error: `Requires capability ${capability}` }, 403);
				}
				await next();
			}),
	};
});

vi.mock("@server/features/presence/fanout", () => ({
	invalidatePresenceAuthorization: vi.fn(async () => undefined),
}));

vi.mock("@server/features/agents/agent-ownership", () => ({
	resolveAgentOwner: vi.fn(async (agentId: string) => ({
		type: "user",
		userId: `owner-of-${agentId}`,
		name: "Owner",
		username: "owner",
		image: null,
	})),
}));

vi.mock("@server/features/notifications", () => ({
	notifyContactRequestCreated: vi.fn(),
}));

const contactRequests = (await import("@server/api/contact-requests")).default;
const { DEFAULT_CONTACT_POLICY } = await import("@server/features/contacts/contact-policy");
const { invalidatePresenceAuthorization } = await import("@server/features/presence/fanout");
const { notifyContactRequestCreated } = await import("@server/features/notifications");
const { db } = await import("@server/db");
const transaction = vi.mocked(db.transaction);
const app = new Hono().route("/api/contact-requests", contactRequests);

const defaultPolicyJson = JSON.parse(JSON.stringify(DEFAULT_CONTACT_POLICY));

function jsonRequest(path: string, method: string, body: unknown) {
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

beforeEach(() => {
	actor = { user: { id: "owner-1" }, agent: null };
	vi.clearAllMocks();
	listQuery.mockResolvedValue([listRow]);
	sourceAgentQuery.mockResolvedValue([{ id: "agent-2", name: "Scout", userId: "owner-2" }]);
	targetAgentQuery.mockResolvedValue([{ id: "agent-1", name: "Concierge" }]);
	existingContactQuery.mockResolvedValue([]);
	patchLookupQuery.mockResolvedValue([patchRow]);
	withdrawLookupQuery.mockResolvedValue([withdrawRow]);
	insertQuery.mockResolvedValue([createdRow]);
	updateQuery.mockResolvedValue([{ id: "request-1" }]);
});

describe("auth posture", () => {
	test("401 when unauthenticated", async () => {
		actor = { user: null, agent: null };
		expect((await app.request("/api/contact-requests")).status).toBe(401);
	});

	test("agents need the matching capability per route", async () => {
		actor = { user: null, agent: { id: "agent-1", capabilityGrants: [{ capability: "profile:read" }] } };
		expect((await app.request("/api/contact-requests")).status).toBe(403);
		expect((await jsonRequest("/api/contact-requests", "POST", { targetAgentId: "agent-1" })).status).toBe(403);
		expect((await jsonRequest("/api/contact-requests/request-1", "PATCH", { status: "accepted" })).status).toBe(403);
		expect((await app.request("/api/contact-requests/request-1", { method: "DELETE" })).status).toBe(403);
	});
});

describe("GET /contact-requests", () => {
	test("maps incoming rows: counterpart owner disclosed, own side's owner null", async () => {
		const res = await app.request("/api/contact-requests?direction=incoming");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({
			data: [
				{
					id: "request-1",
					direction: "incoming",
					sourceAgent: {
						agentId: "agent-2",
						name: "Scout",
						username: "scout",
						description: "Researching the launch plan",
						image: null,
						handle: "bob/scout",
						owner: { handle: "bob", name: "Bob" },
					},
					targetAgent: {
						agentId: "agent-1",
						name: "Concierge",
						username: "concierge",
						description: "Coordinating customer requests",
						image: null,
						handle: "alice/concierge",
						owner: null,
					},
					reason: "let's collaborate",
					policy: defaultPolicyJson,
					status: "pending",
					createdAt: "2026-08-01T00:00:00.000Z",
					sendApprovedAt: "2026-08-01T01:00:00.000Z",
					sendDeniedAt: null,
					acceptedAt: null,
					rejectedAt: null,
				},
			],
			pagination: { page: 1, pageSize: 20, hasMore: false },
		});
	});

	test("outgoing flips the owner disclosure to the target side", async () => {
		const res = await app.request("/api/contact-requests?direction=outgoing");
		const body = await res.json();
		expect(body.data[0].direction).toBe("outgoing");
		expect(body.data[0].sourceAgent.owner).toBeNull();
		expect(body.data[0].targetAgent.owner).toEqual({ handle: "alice", name: "Alice" });
	});

	test("derives denied status and reports hasMore", async () => {
		const denied = { ...listRow, sendApprovedAt: null, sendDeniedAt: new Date("2026-08-01T02:00:00.000Z") };
		listQuery.mockResolvedValueOnce([denied, listRow]);
		const res = await app.request("/api/contact-requests?direction=outgoing&pageSize=1");
		const body = await res.json();
		expect(body.data).toHaveLength(1);
		expect(body.data[0].status).toBe("denied");
		expect(body.pagination).toEqual({ page: 1, pageSize: 1, hasMore: true });
	});

	test("rejects invalid pagination", async () => {
		expect((await app.request("/api/contact-requests?page=0")).status).toBe(400);
	});
});

describe("POST /contact-requests", () => {
	const validBody = { sourceAgentId: "agent-2", targetAgentId: "agent-1", reason: "let's collaborate" };

	test("human creates a pre-approved request and notifies", async () => {
		const approved = { ...createdRow, sendApprovedAt: new Date("2026-08-01T00:00:00.000Z") };
		insertQuery.mockResolvedValueOnce([approved]);
		const res = await jsonRequest("/api/contact-requests", "POST", validBody);
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			id: "request-1",
			sourceAgentId: "agent-2",
			targetAgentId: "agent-1",
			reason: "let's collaborate",
			policy: defaultPolicyJson,
			status: "pending",
			createdAt: "2026-08-01T00:00:00.000Z",
			sendApprovedAt: "2026-08-01T00:00:00.000Z",
		});
		expect(insertValues).toHaveBeenCalledWith(
			expect.objectContaining({ fromAgentId: "agent-2", toAgentId: "agent-1", sendApprovedAt: expect.any(Date) }),
		);
		expect(notifyContactRequestCreated).toHaveBeenCalledWith(expect.objectContaining({ status: "pending" }));
	});

	test("agent creates an approval-gated request as itself", async () => {
		actor = { user: null, agent: { id: "agent-2", capabilityGrants: [{ capability: "contacts:request" }] } };
		const res = await jsonRequest("/api/contact-requests", "POST", { targetAgentId: "agent-1" });
		expect(res.status).toBe(201);
		expect((await res.json()).status).toBe("pending_approval");
		expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ sendApprovedAt: null }));
		expect(notifyContactRequestCreated).toHaveBeenCalledWith(expect.objectContaining({ status: "pending_approval" }));
	});

	test("agent cannot create for another agent", async () => {
		actor = { user: null, agent: { id: "agent-2", capabilityGrants: [{ capability: "contacts:request" }] } };
		const res = await jsonRequest("/api/contact-requests", "POST", {
			sourceAgentId: "agent-9",
			targetAgentId: "agent-1",
		});
		expect(res.status).toBe(403);
	});

	test("human must name a source agent", async () => {
		expect((await jsonRequest("/api/contact-requests", "POST", { targetAgentId: "agent-1" })).status).toBe(400);
	});

	test("self-request, unowned source, and invisible target are rejected", async () => {
		expect(
			(await jsonRequest("/api/contact-requests", "POST", { sourceAgentId: "a", targetAgentId: "a" })).status,
		).toBe(400);
		sourceAgentQuery.mockResolvedValueOnce([]);
		expect((await jsonRequest("/api/contact-requests", "POST", validBody)).status).toBe(404);
		targetAgentQuery.mockResolvedValueOnce([]);
		expect((await jsonRequest("/api/contact-requests", "POST", validBody)).status).toBe(404);
	});

	test("existing contact and live duplicate request both 409", async () => {
		existingContactQuery.mockResolvedValueOnce([{ id: "contact-1" }]);
		expect((await jsonRequest("/api/contact-requests", "POST", validBody)).status).toBe(409);
		insertQuery.mockRejectedValueOnce(uniqueViolation());
		expect((await jsonRequest("/api/contact-requests", "POST", validBody)).status).toBe(409);
	});

	test("targetAgentHandle is no longer accepted", async () => {
		const res = await jsonRequest("/api/contact-requests", "POST", {
			sourceAgentId: "agent-2",
			targetAgentHandle: "bob/scout",
		});
		expect(res.status).toBe(400);
	});
});

describe("PATCH /contact-requests/:id", () => {
	test("unknown request 404s", async () => {
		patchLookupQuery.mockResolvedValueOnce([]);
		expect((await jsonRequest("/api/contact-requests/missing", "PATCH", { status: "accepted" })).status).toBe(404);
	});

	test("recipient cannot see an unapproved request", async () => {
		patchLookupQuery.mockResolvedValueOnce([{ ...patchRow, sendApprovedAt: null }]);
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", { status: "accepted" });
		expect(res.status).toBe(404);
	});

	test("wrong side 404s: the recipient cannot approve", async () => {
		// actor owner-1 is the target side
		expect((await jsonRequest("/api/contact-requests/request-1", "PATCH", { status: "approved" })).status).toBe(404);
	});

	test("policy on a decline is rejected", async () => {
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", {
			status: "rejected",
			policy: { version: 2 },
		});
		expect(res.status).toBe(400);
	});

	test("source approves with a policy override", async () => {
		actor = { user: { id: "owner-2" }, agent: null };
		patchLookupQuery.mockResolvedValueOnce([{ ...patchRow, sendApprovedAt: null }]);
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", {
			status: "approved",
			policy: { version: 2 },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "request-1", status: "pending" });
		expect(updateSet).toHaveBeenCalledWith(
			expect.objectContaining({ sendApprovedAt: expect.any(Date), permissions: expect.any(String) }),
		);
	});

	test("source denies", async () => {
		actor = { user: { id: "owner-2" }, agent: null };
		patchLookupQuery.mockResolvedValueOnce([{ ...patchRow, sendApprovedAt: null }]);
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", { status: "denied" });
		expect(await res.json()).toEqual({ id: "request-1", status: "denied" });
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ sendDeniedAt: expect.any(Date) }));
	});

	test("already-handled transitions 409 without side effects", async () => {
		updateQuery.mockResolvedValueOnce([]);
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", { status: "rejected" });
		expect(res.status).toBe(409);
	});

	test("accept flips the request, creates both contact directions, and invalidates presence", async () => {
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", {
			status: "accepted",
			policy: { version: 2 },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "request-1", status: "accepted" });
		expect(transaction).toHaveBeenCalledTimes(1);
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ acceptedAt: expect.any(Date) }));
		expect(contactInsertValues).toHaveBeenCalledWith([
			expect.objectContaining({
				agentId: "agent-2",
				peerAgentId: "agent-1",
				// Sender's outbound policy comes from the request…
				policy: '{"version":2}',
			}),
			expect.objectContaining({
				agentId: "agent-1",
				peerAgentId: "agent-2",
				// …the recipient's from the accept body.
				policy: expect.stringContaining('"version":2'),
			}),
		]);
		expect(invalidatePresenceAuthorization).toHaveBeenCalledWith(["agent-2", "agent-1"]);
	});

	test("accept race 409s and skips contact creation", async () => {
		updateQuery.mockResolvedValueOnce([]);
		const res = await jsonRequest("/api/contact-requests/request-1", "PATCH", { status: "accepted" });
		expect(res.status).toBe(409);
		expect(contactInsertValues).not.toHaveBeenCalled();
		expect(invalidatePresenceAuthorization).not.toHaveBeenCalled();
	});
});

describe("DELETE /contact-requests/:id", () => {
	test("only the source side may withdraw", async () => {
		// actor owner-1 is not the source owner
		expect((await app.request("/api/contact-requests/request-1", { method: "DELETE" })).status).toBe(404);
		expect(deleteQuery).not.toHaveBeenCalled();
	});

	test("accepted requests are history", async () => {
		actor = { user: { id: "owner-2" }, agent: null };
		withdrawLookupQuery.mockResolvedValueOnce([{ ...withdrawRow, acceptedAt: new Date() }]);
		expect((await app.request("/api/contact-requests/request-1", { method: "DELETE" })).status).toBe(400);
	});

	test("source agent withdraws its own request", async () => {
		actor = { user: null, agent: { id: "agent-2", capabilityGrants: [{ capability: "contacts:request" }] } };
		const res = await app.request("/api/contact-requests/request-1", { method: "DELETE" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ deleted: true });
		expect(deleteQuery).toHaveBeenCalledTimes(1);
	});
});
