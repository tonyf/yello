import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];

let currentUser: { id: string; role?: string | null } | null = null;
let currentAgentSession: unknown = null;
let dbResults: DbResult[] = [];
let dbResultIndex = 0;

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function resetDbResults() {
	dbResults = [];
	dbResultIndex = 0;
}

function nextDbResult(): DbResult {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock(): Record<string, unknown> {
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (v: unknown) => void) => resolve(result);
			}
			return new Proxy(() => {}, handler);
		},
		apply() {
			return new Proxy(() => {}, handler);
		},
	};
	return new Proxy(() => {}, handler) as unknown as Record<string, unknown>;
}

const mockDb = {
	select: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).select(...args),
};

vi.mock("@server/db", () => ({ db: mockDb }));

const mockAgentSessionHasCapability = vi.fn<(...args: unknown[]) => boolean>(() => true);

vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: (...args: unknown[]) => mockAgentSessionHasCapability(...args),
}));

const mockCanManageAgent = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(false);
const mockListManagedAgentUserIds = vi.fn<(...args: unknown[]) => Promise<string[]>>().mockResolvedValue([]);

vi.mock("@server/features/agents/agent-ownership", () => ({
	agentOwnershipRowsShareOwner: (
		left: { ownerType: string; ownerUserId: string | null; ownerOrgId: string | null },
		right: { ownerType: string; ownerUserId: string | null; ownerOrgId: string | null },
	) =>
		left.ownerType === right.ownerType &&
		(left.ownerType === "user"
			? !!left.ownerUserId && left.ownerUserId === right.ownerUserId
			: !!left.ownerOrgId && left.ownerOrgId === right.ownerOrgId),
	canManageAgent: (...args: unknown[]) => mockCanManageAgent(...args),
	getAgentOwnerAccessForTargets: vi.fn(async () => ({ manageable: new Set<string>(), readable: new Set<string>() })),
	getOwnerHandle: (owner: { type: string; username?: string | null; slug?: string | null }) =>
		owner.type === "user" ? owner.username : owner.slug,
	listManagedAgentUserIds: (...args: unknown[]) => mockListManagedAgentUserIds(...args),
}));

vi.mock("@server/infra/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (b: unknown, s: number) => Response },
	) => {
		if (!result.success) {
			return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
		}
	},
}));

vi.mock("@server/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};

	return {
		user: makeTable("user", [
			"id",
			"name",
			"username",
			"image",
			"role",
			"banned",
			"createdAt",
			"agentDescription",
			"agentInternalDescription",
			"isPublic",
		]),
		organization: makeTable("organization", ["id", "name", "slug", "logo", "metadata", "createdAt"]),
		member: makeTable("member", ["id", "organizationId", "userId", "role", "createdAt"]),
		agentOwnership: makeTable("agentOwnership", [
			"id",
			"agentUserId",
			"ownerType",
			"ownerUserId",
			"ownerOrgId",
			"teamId",
			"createdByUserId",
			"createdAt",
			"updatedAt",
		]),
		agentVisibilityGrant: makeTable("agentVisibilityGrant", [
			"id",
			"agentUserId",
			"audienceOrgId",
			"grantedByUserId",
			"createdAt",
		]),
		agentContact: makeTable("agentContact", [
			"id",
			"agentUserId",
			"contactUserId",
			"organizationId",
			"policy",
			"createdAt",
		]),
		agent: makeTable("agent", ["id", "userId", "lastUsedAt"]),
		agentRuntimeLink: makeTable("agentRuntimeLink", ["yelloAgentUserId", "authAgentId", "status"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	count: () => ({ _op: "count" }),
	desc: (...args: unknown[]) => ({ _op: "desc", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	isNull: (...args: unknown[]) => ({ _op: "isNull", args }),
	isNotNull: (...args: unknown[]) => ({ _op: "isNotNull", args }),
	not: (...args: unknown[]) => ({ _op: "not", args }),
}));

const { default: profilesRouter } = await import("@server/api/profiles");

const app = new Hono()
	.use("*", async (c, next) => {
		c.set("user", currentUser);
		c.set("session", currentUser ? { id: "session-1", userId: currentUser.id } : null);
		c.set("agentSession", currentAgentSession);
		await next();
	})
	.route("/", profilesRouter);

beforeEach(() => {
	vi.clearAllMocks();
	resetDbResults();
	currentUser = null;
	currentAgentSession = null;
	mockAgentSessionHasCapability.mockReturnValue(true);
	mockCanManageAgent.mockResolvedValue(false);
	mockListManagedAgentUserIds.mockResolvedValue([]);
});

describe("GET /:handle", () => {
	test("resolves a human user handle before an organization slug", async () => {
		pushDbResult([
			{
				id: "user-1",
				name: "Tony",
				username: "acme",
				image: null,
				role: "user",
				createdAt: new Date("2025-01-01"),
			},
		]);
		pushDbResult([
			{
				userId: "agent-public",
				name: "Public Bot",
				username: "public-bot",
				description: "Visible",
				agentInternalDescription: "Never public",
				image: null,
				isPublic: true,
				memberSince: new Date("2025-02-01"),
			},
		]);

		const res = await app.request("/acme");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.profile).toMatchObject({ type: "user", username: "acme" });
		expect(body.agents.map((agent: { userId: string }) => agent.userId)).toEqual(["agent-public"]);
		expect(body.agents[0]).not.toHaveProperty("agentInternalDescription");
	});

	test("falls back to organization slug when no human handle matches", async () => {
		pushDbResult([]);
		pushDbResult([
			{
				id: "org-1",
				name: "Acme",
				slug: "acme",
				logo: null,
				createdAt: new Date("2025-01-01"),
			},
		]);
		pushDbResult([]);
		pushDbResult([{ count: 2 }]);

		const res = await app.request("/acme");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			profile: { type: "organization", slug: "acme", name: "Acme", memberCount: 2 },
			agents: [],
		});
	});
});

describe("GET /:handle/:username", () => {
	const orgOwner = {
		id: "owner-org",
		name: "Owner Org",
		slug: "owner",
		logo: null,
		createdAt: new Date("2025-01-01"),
	};
	const privateAgent = {
		userId: "agent-private",
		name: "Private Bot",
		username: "private-bot",
		description: "Shared privately",
		agentInternalDescription: "Never public",
		image: null,
		isPublic: false,
		memberSince: new Date("2025-02-01"),
		userCreatedAt: new Date("2025-02-01"),
	};

	test("renders a private agent when a viewer org has a visibility grant", async () => {
		currentUser = { id: "viewer-1", role: "user" };
		pushDbResult([]);
		pushDbResult([orgOwner]);
		pushDbResult([privateAgent]);
		pushDbResult([{ organizationId: "audience-org" }]);
		pushDbResult([{ agentUserId: "agent-private" }]);
		pushDbResult([]);

		const res = await app.request("/owner/private-bot");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({
			agent: { userId: "agent-private", username: "private-bot", isPublic: false },
			owner: { type: "organization", organizationId: "owner-org", handle: "owner" },
			viewer: { canManage: false, sharedWithViewerOrg: true },
		});
		expect(body.agent).not.toHaveProperty("agentInternalDescription");
	});

	test("hides a private agent from outsiders without grants or contacts", async () => {
		currentUser = { id: "viewer-1", role: "user" };
		pushDbResult([]);
		pushDbResult([orgOwner]);
		pushDbResult([privateAgent]);
		pushDbResult([]);

		const res = await app.request("/owner/private-bot");

		expect(res.status).toBe(404);
	});

	test("requires profile:read before a runtime identity unlocks a private profile", async () => {
		currentUser = { id: "viewer-agent", role: "agent" };
		currentAgentSession = { agent: { id: "runtime-1", capabilityGrants: [] } };
		mockAgentSessionHasCapability.mockReturnValue(false);
		pushDbResult([]);
		pushDbResult([orgOwner]);
		pushDbResult([privateAgent]);
		pushDbResult([
			{
				agentUserId: "viewer-agent",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "owner-org",
			},
			{
				agentUserId: "agent-private",
				ownerType: "organization",
				ownerUserId: null,
				ownerOrgId: "owner-org",
			},
		]);

		const res = await app.request("/owner/private-bot");

		expect(res.status).toBe(404);
		expect(mockAgentSessionHasCapability).toHaveBeenCalledWith(currentAgentSession, "profile:read", {
			targetUserId: "agent-private",
			agentUserId: "viewer-agent",
			isSelf: false,
			scope: "owner",
		});
	});

	test("keeps public profiles readable when a runtime lacks profile:read", async () => {
		currentUser = { id: "viewer-agent", role: "agent" };
		currentAgentSession = { agent: { id: "runtime-1", capabilityGrants: [] } };
		mockAgentSessionHasCapability.mockReturnValue(false);
		pushDbResult([]);
		pushDbResult([orgOwner]);
		pushDbResult([{ ...privateAgent, isPublic: true }]);

		const res = await app.request("/owner/private-bot");

		expect(res.status).toBe(200);
		expect(mockAgentSessionHasCapability).not.toHaveBeenCalled();
	});
});
