import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Actor = {
	user: { id: string } | null;
	agent: { id: string; isPublic?: boolean; capabilityGrants: Array<{ capability: string }> } | null;
};

let actor: Actor = { user: null, agent: null };

const listRow = {
	id: "contact-1",
	contactAgentId: "peer-1",
	tags: '["ally"]',
	policy: null,
	createdAt: new Date("2026-08-01T00:00:00.000Z"),
	peer: {
		agentId: "peer-1",
		name: "Peer",
		username: "peer",
		description: "Coordinating the private launch",
		image: null,
		isPublic: false,
		status: "active",
	},
	owner: { handle: "bob", name: "Bob", banned: false },
};

const contactRow = {
	id: "contact-1",
	agentId: "agent-1",
	peerAgentId: "peer-1",
	agent: { userId: "owner-1" },
	peerAgent: { userId: "owner-2" },
};

// Awaited queries, routed by table + selected fields. The owned-agent-id and
// chats-between-pair subqueries are only embedded via inArray and never resolve.
const listQuery = vi.fn(async (): Promise<Array<typeof listRow>> => [listRow]);
const tagUpdateSet = vi.fn();
const tagUpdateQuery = vi.fn(
	async (): Promise<Array<{ id: string; tags: string | null }>> => [{ id: "contact-1", tags: '["ally","b2b"]' }],
);
const findContact = vi.fn(async (): Promise<typeof contactRow | undefined> => contactRow);
const pairDeleteQuery = vi.fn(async () => [{ id: "contact-1" }, { id: "contact-2" }]);
const grantRevokeQuery = vi.fn(async (): Promise<Array<{ id: string; chatId: string; fromAgentId: string }>> => []);
const permissionExpireQuery = vi.fn(async () => []);
const policyDeleteQuery = vi.fn(async () => []);

vi.mock("@server/db", async () => {
	const schema = await import("@server/db/schema");
	const thenable = (result: Promise<unknown>) => ({
		returning: () => result,
		getSQL: () => sql`1`,
		// biome-ignore lint/suspicious/noThenProperty: mimics Drizzle's awaitable query builder
		then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
			result.then(resolve, reject),
	});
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
					const result = table === schema.contact && "peer" in fields ? listQuery() : Promise.resolve([]);
					return result.then(resolve, reject);
				},
			};
			return chain;
		},
	});
	const update = (table: unknown) => ({
		set: (values: unknown) => ({
			where: () => {
				if (table === schema.contact) {
					tagUpdateSet(values);
					return thenable(tagUpdateQuery());
				}
				if (table === schema.chatShareGrant) return thenable(grantRevokeQuery());
				return thenable(permissionExpireQuery());
			},
		}),
	});
	const del = (table: unknown) => ({
		where: () => thenable(table === schema.contact ? pairDeleteQuery() : policyDeleteQuery()),
	});
	const tx = { select, update, delete: del };
	const transaction = vi.fn(async (callback: (transactionDb: typeof tx) => Promise<unknown>) => callback(tx));
	return {
		db: {
			select,
			update,
			delete: del,
			transaction,
			query: { contact: { findFirst: findContact } },
		},
	};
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

vi.mock("@server/features/data-sharing/events", () => ({
	appendDataSharingEvent: vi.fn(async () => undefined),
}));

const contacts = (await import("@server/api/contacts")).default;
const { DEFAULT_CONTACT_POLICY } = await import("@server/features/contacts/contact-policy");
const { invalidatePresenceAuthorization } = await import("@server/features/presence/fanout");
const { appendDataSharingEvent } = await import("@server/features/data-sharing/events");
const { db } = await import("@server/db");
const transaction = vi.mocked(db.transaction);
const app = new Hono().route("/api/contacts", contacts);

const defaultPolicyJson = JSON.parse(JSON.stringify(DEFAULT_CONTACT_POLICY));

function jsonPatch(path: string, body: unknown) {
	return app.request(path, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("contacts surface", () => {
	beforeEach(() => {
		actor = { user: { id: "owner-1" }, agent: null };
		listQuery.mockClear();
		listQuery.mockResolvedValue([listRow]);
		tagUpdateSet.mockClear();
		tagUpdateQuery.mockClear();
		tagUpdateQuery.mockResolvedValue([{ id: "contact-1", tags: '["ally","b2b"]' }]);
		findContact.mockClear();
		findContact.mockResolvedValue(contactRow);
		pairDeleteQuery.mockClear();
		pairDeleteQuery.mockResolvedValue([{ id: "contact-1" }, { id: "contact-2" }]);
		grantRevokeQuery.mockClear();
		grantRevokeQuery.mockResolvedValue([]);
		permissionExpireQuery.mockClear();
		policyDeleteQuery.mockClear();
		transaction.mockClear();
		vi.mocked(invalidatePresenceAuthorization).mockClear();
		vi.mocked(appendDataSharingEvent).mockClear();
	});

	test("unauthenticated requests are rejected before any lookup", async () => {
		actor = { user: null, agent: null };
		expect((await app.request("/api/contacts")).status).toBe(401);
		expect((await jsonPatch("/api/contacts/contact-1", { tags: [] })).status).toBe(401);
		expect((await app.request("/api/contacts/contact-1", { method: "DELETE" })).status).toBe(401);
		expect(listQuery).not.toHaveBeenCalled();
		expect(tagUpdateSet).not.toHaveBeenCalled();
		expect(findContact).not.toHaveBeenCalled();
	});

	test("agent sessions are gated per capability while humans pass", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "agent-1", capabilityGrants: [] } };
		expect((await app.request("/api/contacts")).status).toBe(403);
		expect((await jsonPatch("/api/contacts/contact-1", { tags: ["ally"] })).status).toBe(403);
		expect((await app.request("/api/contacts/contact-1", { method: "DELETE" })).status).toBe(403);

		actor = {
			user: { id: "owner-1" },
			agent: { id: "agent-1", capabilityGrants: [{ capability: "contacts:list" }] },
		};
		expect((await app.request("/api/contacts")).status).toBe(200);
		expect((await jsonPatch("/api/contacts/contact-1", { tags: ["ally"] })).status).toBe(200);
		expect((await app.request("/api/contacts/contact-1", { method: "DELETE" })).status).toBe(403);
	});

	test("a private agent can list, tag, and remove contacts with the corresponding capabilities", async () => {
		actor = {
			user: { id: "owner-1" },
			agent: {
				id: "agent-1",
				isPublic: false,
				capabilityGrants: [{ capability: "contacts:list" }],
			},
		};

		const response = await app.request("/api/contacts");
		expect(response.status).toBe(200);
		expect(listQuery).toHaveBeenCalledTimes(1);
		expect((await jsonPatch("/api/contacts/contact-1", { tags: ["ally"] })).status).toBe(200);

		actor.agent = {
			id: "agent-1",
			isPublic: false,
			capabilityGrants: [{ capability: "contacts:remove" }],
		};
		expect((await app.request("/api/contacts/contact-1", { method: "DELETE" })).status).toBe(200);
	});

	test("the list maps rows into contact entries with server-computed handles", async () => {
		const response = await app.request("/api/contacts");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			data: [
				{
					id: "contact-1",
					contactAgentId: "peer-1",
					tags: ["ally"],
					available: true,
					createdAt: "2026-08-01T00:00:00.000Z",
					policy: defaultPolicyJson,
					peer: {
						agentId: "peer-1",
						name: "Peer",
						username: "peer",
						description: "Coordinating the private launch",
						image: null,
						isPublic: false,
						handle: "bob/peer",
						owner: { handle: "bob", name: "Bob" },
					},
				},
			],
			pagination: { page: 1, pageSize: 20, hasMore: false },
		});
	});

	test("the list coerces string paging params and reports hasMore from the extra row", async () => {
		listQuery.mockResolvedValue([listRow, { ...listRow, id: "contact-2" }]);
		const response = await app.request("/api/contacts?page=2&pageSize=1");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.data).toHaveLength(1);
		expect(body.pagination).toEqual({ page: 2, pageSize: 1, hasMore: true });

		expect((await app.request("/api/contacts?page=0")).status).toBe(400);
		expect((await app.request("/api/contacts?pageSize=101")).status).toBe(400);
	});

	test("the tag filter rejects invalid tags and normalizes valid ones", async () => {
		expect((await app.request("/api/contacts?tag=Bad%20Tag!")).status).toBe(400);
		expect(listQuery).not.toHaveBeenCalled();
		expect((await app.request("/api/contacts?tag=ALLY")).status).toBe(200);
		expect(listQuery).toHaveBeenCalledTimes(1);
	});

	test("a banned owner or non-active peer yields an unavailable row without peer data", async () => {
		listQuery.mockResolvedValue([
			{ ...listRow, owner: { ...listRow.owner, banned: true } },
			{ ...listRow, id: "contact-2", peer: { ...listRow.peer, status: "revoked" } },
		]);
		const response = await app.request("/api/contacts");
		const body = await response.json();
		expect(body.data.map((row: { available: boolean; peer: unknown }) => [row.available, row.peer])).toEqual([
			[false, null],
			[false, null],
		]);
	});

	test("humans list without selecting an agent, and agentId narrows as a filter", async () => {
		expect((await app.request("/api/contacts")).status).toBe(200);
		expect((await app.request("/api/contacts?agentId=agent-1")).status).toBe(200);
		expect(listQuery).toHaveBeenCalledTimes(2);
	});

	test("tag replacement normalizes, dedupes, and echoes the stored tags", async () => {
		const response = await jsonPatch("/api/contacts/contact-1", { tags: [" Ally ", "ALLY", "b2b"] });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ id: "contact-1", tags: ["ally", "b2b"] });
		expect(tagUpdateSet).toHaveBeenCalledWith({ tags: '["ally","b2b"]' });
	});

	test("invalid tag payloads are rejected without touching the row", async () => {
		for (const tags of [[""], ["a".repeat(33)], ["Not Valid!"], Array.from({ length: 11 }, (_, i) => `t${i}`)]) {
			expect((await jsonPatch("/api/contacts/contact-1", { tags })).status).toBe(400);
		}
		expect((await jsonPatch("/api/contacts/contact-1", { tags: "ally" })).status).toBe(400);
		expect(tagUpdateSet).not.toHaveBeenCalled();
	});

	test("tagging a row the caller does not own folds into a 404", async () => {
		tagUpdateQuery.mockResolvedValue([]);
		const response = await jsonPatch("/api/contacts/contact-1", { tags: ["ally"] });
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "Contact not found" });
	});

	test("removing an unknown or unowned contact is a 404 without a transaction", async () => {
		findContact.mockResolvedValue(undefined);
		const response = await app.request("/api/contacts/contact-9", { method: "DELETE" });
		expect(response.status).toBe(404);
		expect(transaction).not.toHaveBeenCalled();
		expect(vi.mocked(invalidatePresenceAuthorization)).not.toHaveBeenCalled();
	});

	test("a same-owner removal deletes the pair and preserves sharing grants", async () => {
		findContact.mockResolvedValue({ ...contactRow, peerAgent: { userId: "owner-1" } });
		const response = await app.request("/api/contacts/contact-1", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ removed: true, revokedGrantCount: 0 });
		expect(pairDeleteQuery).toHaveBeenCalledTimes(1);
		expect(grantRevokeQuery).not.toHaveBeenCalled();
		expect(permissionExpireQuery).not.toHaveBeenCalled();
		expect(policyDeleteQuery).not.toHaveBeenCalled();
		expect(vi.mocked(invalidatePresenceAuthorization)).toHaveBeenCalledWith(["agent-1", "peer-1"]);
		expect(vi.mocked(appendDataSharingEvent)).not.toHaveBeenCalled();
	});

	test("a cross-owner removal revokes grants, expires pending permissions, and emits events", async () => {
		grantRevokeQuery.mockResolvedValue([
			{ id: "grant-1", chatId: "chat-1", fromAgentId: "agent-1" },
			{ id: "grant-2", chatId: "chat-1", fromAgentId: "peer-1" },
		]);
		const response = await app.request("/api/contacts/contact-1", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ removed: true, revokedGrantCount: 2 });
		expect(permissionExpireQuery).toHaveBeenCalledTimes(1);
		expect(policyDeleteQuery).toHaveBeenCalledTimes(1);
		expect(vi.mocked(appendDataSharingEvent)).toHaveBeenCalledTimes(2);
		expect(vi.mocked(appendDataSharingEvent)).toHaveBeenCalledWith({
			chatId: "chat-1",
			event: "permission.grant.revoked",
			senderAgentId: "agent-1",
			refId: "grant-1",
		});
		// Events append only after the removal transaction has committed.
		expect(transaction.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(appendDataSharingEvent).mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY,
		);
	});

	test("losing the concurrent-removal race reports removed:false without side effects", async () => {
		pairDeleteQuery.mockResolvedValue([]);
		const response = await app.request("/api/contacts/contact-1", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ removed: false, revokedGrantCount: 0 });
		expect(grantRevokeQuery).not.toHaveBeenCalled();
		expect(vi.mocked(invalidatePresenceAuthorization)).not.toHaveBeenCalled();
		expect(vi.mocked(appendDataSharingEvent)).not.toHaveBeenCalled();
	});

	test("a drifted one-way edge still removes as a full pair", async () => {
		findContact.mockResolvedValue({ ...contactRow, peerAgent: { userId: "owner-1" } });
		pairDeleteQuery.mockResolvedValue([{ id: "contact-1" }]);
		const response = await app.request("/api/contacts/contact-1", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ removed: true, revokedGrantCount: 0 });
	});
});
