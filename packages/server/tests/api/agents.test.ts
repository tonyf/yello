import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { uniqueViolation } from "../helpers/pg-errors";

type Actor = {
	user: { id: string } | null;
	agent: { id: string; capabilityGrants: Array<{ capability: string }> } | null;
};

let actor: Actor = { user: null, agent: null };

const agentRow = {
	agentId: "agent-1",
	kind: "persistent",
	name: "Helper",
	username: "helper",
	description: null,
	image: null,
	isPublic: true,
	createdAt: new Date("2026-08-01T00:00:00.000Z"),
	owner: { userId: "owner-1", name: "Alice", username: "alice", image: null },
};

const expectedRow = {
	agentId: "agent-1",
	kind: "persistent",
	name: "Helper",
	username: "helper",
	description: null,
	image: null,
	isPublic: true,
	canManage: true,
	createdAt: "2026-08-01T00:00:00.000Z",
	handle: "alice/helper",
	ownerHandle: "alice",
	owner: { type: "user", userId: "owner-1", name: "Alice", username: "alice", image: null, handle: "alice" },
};

// Awaited select-builder queries, routed by table + selected fields.
const agentListQuery = vi.fn(async (): Promise<Array<typeof agentRow>> => [agentRow]);
const agentTotalsQuery = vi.fn(async () => [{ total: 1 }]);
const contactsQuery = vi.fn(
	async (): Promise<
		Array<{
			contactId: string;
			contactAgentId: string;
			contactName: string;
			contactImage: string | null;
			policy: string | null;
			addedAt: Date;
		}>
	> => [],
);
const chatsQuery = vi.fn(async (): Promise<Array<{ id: string }>> => []);
const peersQuery = vi.fn(async (): Promise<Array<{ peerAgentId: string }>> => []);
const findAgent = vi.fn(async (): Promise<Record<string, unknown> | undefined> => undefined);
const findApproval = vi.fn(async (): Promise<{ id: string } | undefined> => undefined);
const updateSet = vi.fn();
const updateQuery = vi.fn(async (): Promise<Array<{ id: string }>> => [{ id: "agent-1" }]);
const deleteAgentQuery = vi.fn(async () => []);
const syncJobValues = vi.fn();

vi.mock("@server/db", async () => {
	const schema = await import("@server/db/schema");
	const select = (fields: Record<string, unknown>) => ({
		from(table: unknown) {
			const chain = {
				innerJoin: () => chain,
				where: () => chain,
				orderBy: () => chain,
				offset: () => chain,
				limit: () => chain,
				getSQL: () => sql`1`,
				// biome-ignore lint/suspicious/noThenProperty: mimics Drizzle's awaitable query builder
				then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
					const result =
						table === schema.agent
							? "total" in fields
								? agentTotalsQuery()
								: agentListQuery()
							: table === schema.contact
								? "contactId" in fields
									? contactsQuery()
									: peersQuery()
								: table === schema.chat
									? chatsQuery()
									: Promise.resolve([]);
					return result.then(resolve, reject);
				},
			};
			return chain;
		},
	});
	return {
		db: {
			select,
			update: () => ({
				set: (values: unknown) => {
					updateSet(values);
					return { where: () => ({ returning: () => updateQuery() }) };
				},
			}),
			delete: () => ({ where: () => deleteAgentQuery() }),
			insert: () => ({
				values: (values: unknown) => {
					syncJobValues(values);
					return { onConflictDoUpdate: () => Promise.resolve([]) };
				},
			}),
			query: {
				agent: { findFirst: findAgent },
				approvalRequest: { findFirst: findApproval },
			},
			transaction: async (callback: (tx: { delete: () => { where: () => Promise<unknown[]> } }) => unknown) =>
				callback({ delete: () => ({ where: () => deleteAgentQuery() }) }),
		},
	};
});

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	return {
		auth: { api: {} },
		requireAuth: createMiddleware(async (c, next) => {
			if (!actor.user && !actor.agent) return c.json({ error: "Unauthorized" }, 401);
			c.set("user", actor.user);
			c.set("agent", actor.agent);
			await next();
		}),
		requireHuman: createMiddleware(async (c, next) => {
			if (!actor.user || actor.agent) return c.json({ error: "Unauthorized" }, 401);
			await next();
		}),
		requireAgent: createMiddleware(async (c, next) => {
			if (!actor.agent) return c.json({ error: "Unauthorized" }, 401);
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

vi.mock("@server/features/agents/username", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/agents/username")>()),
	generateUniqueUsername: vi.fn(async () => "brisk-42"),
}));

vi.mock("@server/infra/s2", () => ({
	chatStreamName: (chatId: string) => `chats/${chatId}`,
	deleteStream: vi.fn(async () => undefined),
}));

vi.mock("@server/features/presence/fanout", () => ({
	invalidatePresenceAuthorization: vi.fn(async () => undefined),
}));

const agents = (await import("@server/api/agents")).default;
const { DEFAULT_CONTACT_POLICY } = await import("@server/features/contacts/contact-policy");
const { deleteStream } = await import("@server/infra/s2");
const { invalidatePresenceAuthorization } = await import("@server/features/presence/fanout");
const app = new Hono().route("/api/agents", agents);

const defaultPolicyJson = JSON.parse(JSON.stringify(DEFAULT_CONTACT_POLICY));

function jsonPatch(path: string, body: unknown) {
	return app.request(path, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("agents surface", () => {
	beforeEach(() => {
		actor = { user: { id: "owner-1" }, agent: null };
		agentListQuery.mockClear();
		agentListQuery.mockResolvedValue([agentRow]);
		agentTotalsQuery.mockClear();
		agentTotalsQuery.mockResolvedValue([{ total: 1 }]);
		contactsQuery.mockClear();
		contactsQuery.mockResolvedValue([]);
		chatsQuery.mockClear();
		chatsQuery.mockResolvedValue([]);
		peersQuery.mockClear();
		peersQuery.mockResolvedValue([]);
		findAgent.mockClear();
		findAgent.mockResolvedValue(undefined);
		findApproval.mockClear();
		findApproval.mockResolvedValue(undefined);
		updateSet.mockClear();
		updateQuery.mockClear();
		updateQuery.mockResolvedValue([{ id: "agent-1" }]);
		deleteAgentQuery.mockClear();
		syncJobValues.mockClear();
		vi.mocked(deleteStream).mockClear();
		vi.mocked(deleteStream).mockResolvedValue(undefined);
		vi.mocked(invalidatePresenceAuthorization).mockClear();
	});

	test("unauthenticated requests are rejected before any lookup", async () => {
		actor = { user: null, agent: null };
		expect((await app.request("/api/agents")).status).toBe(401);
		expect((await jsonPatch("/api/agents/agent-1", { name: "x" })).status).toBe(401);
		expect((await app.request("/api/agents/agent-1/detail")).status).toBe(401);
		expect((await app.request("/api/agents/agent-1", { method: "DELETE" })).status).toBe(401);
		expect(agentListQuery).not.toHaveBeenCalled();
	});

	test("agent sessions are gated per capability and cannot delete", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "agent-1", capabilityGrants: [] } };
		expect((await app.request("/api/agents")).status).toBe(403);
		expect((await jsonPatch("/api/agents/agent-1", { name: "x" })).status).toBe(403);
		expect((await app.request("/api/agents/agent-1/detail")).status).toBe(403);
		expect((await app.request("/api/agents/agent-1", { method: "DELETE" })).status).toBe(401);
	});

	test("owner inventory requires profile:read instead of a contacts capability", async () => {
		actor = {
			user: { id: "owner-1" },
			agent: { id: "agent-1", capabilityGrants: [{ capability: "contacts:list" }] },
		};
		expect((await app.request("/api/agents")).status).toBe(403);
		expect(agentListQuery).not.toHaveBeenCalled();

		actor.agent.capabilityGrants = [{ capability: "profile:read" }];
		const response = await app.request("/api/agents");
		expect(response.status).toBe(200);
		expect((await response.json()).data).toEqual([expectedRow]);
	});

	test("the list returns owned agents with composed handles and totals", async () => {
		const response = await app.request("/api/agents");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			data: [expectedRow],
			pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
		});
	});

	test("list paging coerces string params and computes totalPages", async () => {
		agentTotalsQuery.mockResolvedValue([{ total: 41 }]);
		const response = await app.request("/api/agents?page=2&pageSize=20");
		const body = await response.json();
		expect(body.pagination).toEqual({ page: 2, pageSize: 20, total: 41, totalPages: 3 });
		expect((await app.request("/api/agents?page=0")).status).toBe(400);
	});

	test("generate-username returns an available suggestion", async () => {
		const response = await app.request("/api/agents/generate-username");
		expect(await response.json()).toEqual({ username: "brisk-42" });
	});

	test("a human can preview a pending device request only with its valid user code", async () => {
		findApproval.mockResolvedValue({ id: "approval-1" });
		findAgent.mockResolvedValue({
			name: "Local Runtime",
			status: "pending",
			mode: "delegated",
			capabilityGrants: [
				{ capability: "chats:list", status: "pending" },
				{ capability: "contacts:list", status: "active" },
			],
		});

		const response = await app.request("/api/agents/agent-1/pending-approval?code=abcd1234");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: "Local Runtime",
			status: "pending",
			mode: "delegated",
			agent_capability_grants: [{ capability: "chats:list", status: "pending" }],
		});
		expect(findApproval).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					userCodeHash: { eq: "Ac45pI5fXhTvSpB09d_OTuptJ9dmzlVPap-SzweOk2s" },
				}),
			}),
		);

		findApproval.mockResolvedValue(undefined);
		expect((await app.request("/api/agents/agent-1/pending-approval?code=WRONG-CODE")).status).toBe(404);
	});

	test("an agent session with profile:update edits its own profile but not a sibling's", async () => {
		actor = {
			user: { id: "owner-1" },
			agent: { id: "agent-1", capabilityGrants: [{ capability: "profile:update" }] },
		};
		const own = await jsonPatch("/api/agents/agent-1", { description: "I schedule things" });
		expect(own.status).toBe(200);
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ description: "I schedule things" }));

		updateQuery.mockResolvedValue([]);
		const sibling = await jsonPatch("/api/agents/agent-2", { description: "not mine" });
		expect(sibling.status).toBe(404);
	});

	test("updates return the refreshed agent row", async () => {
		const response = await jsonPatch("/api/agents/agent-1", { name: "Helper", isPublic: false });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(expectedRow);
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ name: "Helper", isPublic: false }));
	});

	test("username updates validate, normalize, and map unique violations to 409", async () => {
		expect((await jsonPatch("/api/agents/agent-1", { username: "!!" })).status).toBe(400);
		expect(updateSet).not.toHaveBeenCalled();

		updateQuery.mockRejectedValueOnce(uniqueViolation());
		expect((await jsonPatch("/api/agents/agent-1", { username: "taken" })).status).toBe(409);

		const renamed = await jsonPatch("/api/agents/agent-1", { username: "Fresh-Name" });
		expect(renamed.status).toBe(200);
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ username: "fresh-name" }));
	});

	test("an empty patch and an unowned row both fail cleanly", async () => {
		expect((await jsonPatch("/api/agents/agent-1", {})).status).toBe(400);
		expect((await jsonPatch("/api/agents/agent-1", { image: "https://example.test/avatar.png" })).status).toBe(400);
		updateQuery.mockResolvedValue([]);
		const response = await jsonPatch("/api/agents/agent-9", { name: "x" });
		expect(response.status).toBe(404);
	});

	test("detail is owner-only and parses contact policies", async () => {
		agentListQuery.mockResolvedValue([{ ...agentRow, lastUsedAt: null } as never]);
		contactsQuery.mockResolvedValue([
			{
				contactId: "contact-1",
				contactAgentId: "peer-1",
				contactName: "Peer",
				contactImage: null,
				policy: null,
				addedAt: new Date("2026-08-02T00:00:00.000Z"),
			},
		]);
		const response = await app.request("/api/agents/agent-1/detail");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.contactCount).toBe(1);
		expect(body.contacts[0]).toEqual({
			contactId: "contact-1",
			contactAgentId: "peer-1",
			contactName: "Peer",
			contactImage: null,
			policy: defaultPolicyJson,
			addedAt: "2026-08-02T00:00:00.000Z",
		});

		actor = { user: { id: "someone-else" }, agent: null };
		expect((await app.request("/api/agents/agent-1/detail")).status).toBe(404);
	});

	test("capabilities come straight off the agent row and its grants", async () => {
		findAgent.mockResolvedValue({
			kind: "ephemeral",
			status: "active",
			mode: "delegated",
			lastUsedAt: new Date("2026-08-03T00:00:00.000Z"),
			capabilityGrants: [
				{
					id: "grant-1",
					capability: "chats:list",
					status: "active",
					expiresAt: null,
					grantedByUser: { name: "Alice" },
				},
			],
		});
		const response = await app.request("/api/agents/agent-1/capabilities");
		expect(await response.json()).toEqual({
			capabilities: [
				{ id: "grant-1", capability: "chats:list", status: "active", grantedByName: "Alice", expiresAt: null },
			],
			agentStatus: "active",
			agentMode: "delegated",
			lastUsedAt: "2026-08-03T00:00:00.000Z",
		});

		findAgent.mockResolvedValue(undefined);
		expect((await app.request("/api/agents/agent-9/capabilities")).status).toBe(404);
	});

	test("deletion tears down chat streams before the row and enqueues billing", async () => {
		findAgent.mockResolvedValue({ id: "agent-1", kind: "persistent" });
		chatsQuery.mockResolvedValue([{ id: "chat-1" }, { id: "chat-2" }]);
		peersQuery.mockResolvedValue([{ peerAgentId: "peer-1" }]);

		const response = await app.request("/api/agents/agent-1", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ removed: true });
		expect(vi.mocked(deleteStream).mock.calls.map(([name]) => name)).toEqual(["chats/chat-1", "chats/chat-2"]);
		expect(vi.mocked(deleteStream).mock.invocationCallOrder[0]).toBeLessThan(
			deleteAgentQuery.mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY,
		);
		expect(syncJobValues).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "agent_billing", subjectId: "owner-1" }),
		);
		expect(vi.mocked(invalidatePresenceAuthorization)).toHaveBeenCalledWith(["agent-1", "peer-1"]);
	});

	test("a failed stream teardown aborts deletion with 503", async () => {
		findAgent.mockResolvedValue({ id: "agent-1", kind: "persistent" });
		chatsQuery.mockResolvedValue([{ id: "chat-1" }]);
		vi.mocked(deleteStream).mockRejectedValue(new Error("S2 unavailable"));

		const response = await app.request("/api/agents/agent-1", { method: "DELETE" });
		expect(response.status).toBe(503);
		expect(deleteAgentQuery).not.toHaveBeenCalled();
		expect(syncJobValues).not.toHaveBeenCalled();
	});

	test("deleting an unknown or unowned agent is a 404 without side effects", async () => {
		const response = await app.request("/api/agents/agent-9", { method: "DELETE" });
		expect(response.status).toBe(404);
		expect(vi.mocked(deleteStream)).not.toHaveBeenCalled();
		expect(deleteAgentQuery).not.toHaveBeenCalled();
	});
});
