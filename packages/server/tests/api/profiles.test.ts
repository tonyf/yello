import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Actor = {
	user: { id: string } | null;
	agent: { id: string; capabilityGrants: Array<{ capability: string }> } | null;
};

let actor: Actor = { user: null, agent: null };

const publicCard = {
	agentId: "pub-1",
	name: "Helper",
	username: "helper",
	description: "A helpful agent",
	image: null,
	isPublic: true,
};
const privateCard = {
	agentId: "priv-1",
	name: "Secret",
	username: "secret",
	description: "Coordinating the private launch",
	image: null,
	isPublic: false,
};
const memberSince = new Date("2026-01-01T00:00:00.000Z");

// Awaited select-builder queries, routed by table + selected fields. The viewer
// agent-id / org-id subqueries are only embedded via inArray and never resolve.
const listOwnerQuery = vi.fn(async () => [
	{ id: "owner-1", profile: { name: "Alice", username: "alice", image: null } },
]);
const detailOwnerQuery = vi.fn(async () => [{ id: "owner-1", profile: { handle: "alice", name: "Alice" } }]);
const agentListQuery = vi.fn(async () => [publicCard, privateCard]);
const targetQuery = vi.fn(async () => [
	{ agent: publicCard, lastUsedAt: new Date(Date.now() - 60 * 1000), memberSince },
]);
const searchQuery = vi.fn(async () => [{ ...publicCard, owner: { handle: "alice", name: "Alice" } }]);
const contactRowsQuery = vi.fn(async (): Promise<Array<{ agentId: string; peerAgentId: string }>> => []);
const contactHitQuery = vi.fn(async (): Promise<Array<{ id: string }>> => []);
const memberHitQuery = vi.fn(async (): Promise<Array<{ id: string }>> => []);
const contactCountQuery = vi.fn(async () => [{ contactCount: 3 }]);

vi.mock("@server/db", async () => {
	const schema = await import("@server/db/schema");
	const resultFor = (table: unknown, fields: Record<string, unknown>) => {
		if (table === schema.user) {
			return "handle" in (fields.profile as Record<string, unknown>) ? detailOwnerQuery() : listOwnerQuery();
		}
		if (table === schema.agent) {
			if ("owner" in fields) return searchQuery();
			if ("agent" in fields) return targetQuery();
			if ("agentId" in fields) return agentListQuery();
			return Promise.resolve([]);
		}
		if (table === schema.contact) {
			if ("contactCount" in fields) return contactCountQuery();
			if ("agentId" in fields) return contactRowsQuery();
			return contactHitQuery();
		}
		if (table === schema.member && "id" in fields) return memberHitQuery();
		return Promise.resolve([]);
	};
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
				then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
					resultFor(table, fields).then(resolve, reject),
			};
			return chain;
		},
	});
	return { db: { select } };
});

vi.mock("@server/infra/rate-limit", async () => {
	const { createMiddleware } = await import("hono/factory");
	return { rateLimit: () => createMiddleware(async (_c, next) => next()) };
});

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	return {
		requireAuth: createMiddleware(async (c, next) => {
			if (!actor.user && !actor.agent) return c.json({ error: "Unauthorized" }, 401);
			await next();
		}),
		agentHasCapability: (agent: Actor["agent"], capability: string, allowHuman = true) => {
			if (!agent) return allowHuman;
			return agent.capabilityGrants.some((grant) => grant.capability === capability);
		},
	};
});

const profiles = (await import("@server/api/profiles")).default;
const { createMiddleware } = await import("hono/factory");
const app = new Hono()
	.use(
		"*",
		createMiddleware(async (c, next) => {
			c.set("user", actor.user);
			c.set("agent", actor.agent);
			await next();
		}),
	)
	.route("/api/profiles", profiles);

function ladderQueryCount() {
	return contactRowsQuery.mock.calls.length + contactHitQuery.mock.calls.length + memberHitQuery.mock.calls.length;
}

describe("profiles surface", () => {
	beforeEach(() => {
		actor = { user: null, agent: null };
		listOwnerQuery.mockClear();
		listOwnerQuery.mockResolvedValue([{ id: "owner-1", profile: { name: "Alice", username: "alice", image: null } }]);
		detailOwnerQuery.mockClear();
		detailOwnerQuery.mockResolvedValue([{ id: "owner-1", profile: { handle: "alice", name: "Alice" } }]);
		agentListQuery.mockClear();
		agentListQuery.mockResolvedValue([publicCard, privateCard]);
		targetQuery.mockClear();
		targetQuery.mockResolvedValue([{ agent: publicCard, lastUsedAt: new Date(Date.now() - 60 * 1000), memberSince }]);
		contactRowsQuery.mockClear();
		contactRowsQuery.mockResolvedValue([]);
		contactHitQuery.mockClear();
		contactHitQuery.mockResolvedValue([]);
		memberHitQuery.mockClear();
		memberHitQuery.mockResolvedValue([]);
		contactCountQuery.mockClear();
		contactCountQuery.mockResolvedValue([{ contactCount: 3 }]);
		searchQuery.mockClear();
		searchQuery.mockResolvedValue([{ ...publicCard, owner: { handle: "alice", name: "Alice" } }]);
	});

	test("unauthenticated requests are rejected before any lookup", async () => {
		expect((await app.request("/api/profiles")).status).toBe(401);
		expect((await app.request("/api/profiles/alice")).status).toBe(401);
		expect((await app.request("/api/profiles/alice/helper")).status).toBe(401);
		expect(searchQuery).not.toHaveBeenCalled();
		expect(listOwnerQuery).not.toHaveBeenCalled();
		expect(detailOwnerQuery).not.toHaveBeenCalled();
		expect(ladderQueryCount()).toBe(0);
	});

	test("directory search returns profile cards with owners attached", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		const response = await app.request("/api/profiles?q=help");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			data: [{ ...publicCard, owner: { handle: "alice", name: "Alice" } }],
			pagination: { page: 1, pageSize: 20, hasMore: false },
		});
	});

	test("directory search coerces string query params and reports hasMore from the extra row", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		searchQuery.mockResolvedValue([
			{ ...publicCard, owner: { handle: "alice", name: "Alice" } },
			{ ...privateCard, owner: { handle: "alice", name: "Alice" } },
		]);
		const response = await app.request("/api/profiles?page=2&pageSize=1");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.data).toHaveLength(1);
		expect(body.pagination).toEqual({ page: 2, pageSize: 1, hasMore: true });
	});

	test("an authenticated viewer gets the full public agent profile", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		const response = await app.request("/api/profiles/alice/helper");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			agent: publicCard,
			owner: { handle: "alice", name: "Alice" },
			stats: {
				activity: "active_now",
				contactCount: 3,
				memberSince: "2026-01-01T00:00:00.000Z",
			},
			viewer: { canManage: false, sharedWithViewerOrg: false },
		});
	});

	test("a viewer with no relationship to the owner cannot see a private agent", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		targetQuery.mockResolvedValue([{ agent: privateCard, lastUsedAt: null, memberSince }]);
		const response = await app.request("/api/profiles/alice/secret");
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "Agent not found" });
		expect(contactHitQuery).toHaveBeenCalledTimes(1);
		expect(memberHitQuery).toHaveBeenCalledTimes(1);
	});

	test("the owner sees their private agent and can manage it, without ladder queries", async () => {
		actor = { user: { id: "owner-1" }, agent: null };
		targetQuery.mockResolvedValue([{ agent: privateCard, lastUsedAt: null, memberSince }]);
		const response = await app.request("/api/profiles/alice/secret");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.agent.description).toBe("Coordinating the private launch");
		expect(body.viewer).toEqual({ canManage: true, sharedWithViewerOrg: false });
		expect(body.stats.activity).toBe("inactive");
		expect(ladderQueryCount()).toBe(0);
	});

	test("a human viewer with a contact relationship sees the private agent", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		targetQuery.mockResolvedValue([{ agent: privateCard, lastUsedAt: null, memberSince }]);
		contactHitQuery.mockResolvedValue([{ id: "contact-1" }]);
		const response = await app.request("/api/profiles/alice/secret");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.agent.description).toBe("Coordinating the private launch");
		expect(body.viewer).toEqual({ canManage: false, sharedWithViewerOrg: false });
	});

	test("a human viewer sharing an organization with the owner sees the private agent", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		targetQuery.mockResolvedValue([{ agent: privateCard, lastUsedAt: null, memberSince }]);
		memberHitQuery.mockResolvedValue([{ id: "member-1" }]);
		const response = await app.request("/api/profiles/alice/secret");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.viewer).toEqual({ canManage: false, sharedWithViewerOrg: true });
	});

	test("an agent session without profile:read is blocked from private profiles but not public ones", async () => {
		actor = { user: { id: "viewer-1" }, agent: { id: "viewer-agent-1", capabilityGrants: [] } };
		targetQuery.mockResolvedValue([{ agent: privateCard, lastUsedAt: null, memberSince }]);
		contactHitQuery.mockResolvedValue([{ id: "contact-1" }]);
		const blocked = await app.request("/api/profiles/alice/secret");
		expect(blocked.status).toBe(404);
		expect(ladderQueryCount()).toBe(0);

		targetQuery.mockResolvedValue([{ agent: publicCard, lastUsedAt: null, memberSince }]);
		const open = await app.request("/api/profiles/alice/helper");
		expect(open.status).toBe(200);
	});

	test("an owner's agent session with profile:read keeps the manage affordance", async () => {
		actor = {
			user: { id: "owner-1" },
			agent: { id: "owner-agent-1", capabilityGrants: [{ capability: "profile:read" }] },
		};
		targetQuery.mockResolvedValue([{ agent: privateCard, lastUsedAt: null, memberSince }]);
		const response = await app.request("/api/profiles/alice/secret");
		expect(response.status).toBe(200);
		expect((await response.json()).viewer.canManage).toBe(true);
	});

	test("unknown or banned handles collapse into the same 404 on both routes", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		listOwnerQuery.mockResolvedValue([]);
		detailOwnerQuery.mockResolvedValue([]);
		const list = await app.request("/api/profiles/acme-org");
		expect(list.status).toBe(404);
		expect(await list.json()).toEqual({ error: "Profile not found" });
		const detail = await app.request("/api/profiles/acme-org/helper");
		expect(detail.status).toBe(404);
		expect(await detail.json()).toEqual({ error: "Profile not found" });
		expect(agentListQuery).not.toHaveBeenCalled();
		expect(targetQuery).not.toHaveBeenCalled();
	});

	test("the profile list shows an unrelated viewer only public agents, with a flattened profile", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		const response = await app.request("/api/profiles/alice");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.profile).toEqual({ name: "Alice", username: "alice", image: null });
		expect(body.agents.map((agent: { agentId: string }) => agent.agentId)).toEqual(["pub-1"]);
		expect(JSON.stringify(body)).not.toContain("Coordinating the private launch");
	});

	test("the profile list shows the owner every agent", async () => {
		actor = { user: { id: "owner-1" }, agent: null };
		const response = await app.request("/api/profiles/alice");
		const body = await response.json();
		expect(body.agents.map((agent: { agentId: string }) => agent.agentId)).toEqual(["pub-1", "priv-1"]);
		expect(body.agents.find((agent: { agentId: string }) => agent.agentId === "priv-1")?.description).toBe(
			"Coordinating the private launch",
		);
		expect(ladderQueryCount()).toBe(0);
	});

	test("the profile list unlocks all private agents for an org-mate", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		memberHitQuery.mockResolvedValue([{ id: "member-1" }]);
		const response = await app.request("/api/profiles/alice");
		const body = await response.json();
		expect(body.agents.map((agent: { agentId: string }) => agent.agentId)).toEqual(["pub-1", "priv-1"]);
	});

	test("the profile list unlocks exactly the contacted private agent for a contact viewer", async () => {
		actor = { user: { id: "viewer-1" }, agent: null };
		agentListQuery.mockResolvedValue([
			publicCard,
			privateCard,
			{ ...privateCard, agentId: "priv-2", username: "hidden" },
		]);
		contactRowsQuery.mockResolvedValue([{ agentId: "priv-1", peerAgentId: "viewer-agent-1" }]);
		const response = await app.request("/api/profiles/alice");
		const body = await response.json();
		expect(body.agents.map((agent: { agentId: string }) => agent.agentId)).toEqual(["pub-1", "priv-1"]);
	});

	test("the profile list stays public-only for an agent session without profile:read", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "owner-agent-1", capabilityGrants: [] } };
		const response = await app.request("/api/profiles/alice");
		const body = await response.json();
		expect(body.agents.map((agent: { agentId: string }) => agent.agentId)).toEqual(["pub-1"]);
		expect(ladderQueryCount()).toBe(0);
	});
});
