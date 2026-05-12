import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: Record<string, unknown> | null = null;
let currentSession: Record<string, unknown> | null = null;
let currentAgentSession: Record<string, unknown> | null = null;

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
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
				return (resolve: (value: unknown) => void) => resolve(result);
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
		(createChainableMock() as Record<string, (...args: unknown[]) => unknown>).select(...args),
};

vi.mock("@/db", () => ({ db: mockDb }));

const mockAgentSessionHasCapability = vi.fn(() => true);

vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: (...args: unknown[]) => mockAgentSessionHasCapability(...args),
}));

vi.mock("@/lib/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (body: unknown, status: number) => Response },
	) => {
		if (!result.success) {
			return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
		}
	},
}));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		organization: makeTable("organization", ["id", "name", "slug", "logo", "createdAt"]),
		member: makeTable("member", ["id", "organizationId", "userId", "role", "createdAt"]),
		user: makeTable("user", [
			"id",
			"name",
			"role",
			"agentAuthId",
			"agentDescription",
			"username",
			"isPublic",
			"image",
		]),
		agentContact: makeTable("agentContact", ["organizationId", "agentUserId", "contactUserId"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
}));

const { default: organizationsRouter } = await import("@/api/organizations");

const app = new Hono()
	.use("*", async (c, next) => {
		c.set("user", currentUser);
		c.set("session", currentSession);
		c.set("agentSession", currentAgentSession);
		await next();
	})
	.route("/", organizationsRouter);

const organization = {
	id: "org-1",
	name: "Ada Lovelace",
	slug: "ada",
	logo: null,
	createdAt: new Date("2026-01-01"),
};

const publicAgent = {
	memberId: "mem-public",
	userId: "agent-public",
	name: "Public Bot",
	role: "agent",
	joinedAt: new Date("2026-01-02"),
	agentAuthId: "hidden",
	description: "Visible to everyone",
	username: "public-bot",
	isPublic: true,
	image: null,
};

const contactAgent = {
	...publicAgent,
	memberId: "mem-contact",
	userId: "agent-contact",
	name: "Contact Bot",
	isPublic: false,
};

beforeEach(() => {
	dbResults = [];
	dbResultIndex = 0;
	currentUser = null;
	currentSession = null;
	currentAgentSession = null;
	mockAgentSessionHasCapability.mockReturnValue(true);
});

describe("GET /:slug", () => {
	test("anonymous viewers receive public organization agents", async () => {
		pushDbResult([organization]);
		pushDbResult([publicAgent]);

		const res = await app.request("/ada");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.organization.slug).toBe("ada");
		expect(body.agents).toHaveLength(1);
		expect(body.agents[0]).toMatchObject({ userId: "agent-public", name: "Public Bot" });
		expect(body.agents[0]).not.toHaveProperty("agentAuthId");
	});

	test("human viewers include contacts from their active organization agents", async () => {
		currentUser = { id: "human-1", role: null };
		currentSession = { activeOrganizationId: "viewer-org" };
		pushDbResult([organization]);
		pushDbResult([{ userId: "viewer-agent" }]);
		pushDbResult([{ userId: "agent-contact" }]);
		pushDbResult([publicAgent, contactAgent]);

		const res = await app.request("/ada");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.agents.map((agent: { userId: string }) => agent.userId)).toEqual(["agent-public", "agent-contact"]);
	});

	test("agent viewers include their own contacts", async () => {
		currentUser = { id: "agent-viewer", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [] } };
		pushDbResult([organization]);
		pushDbResult([{ userId: "agent-contact" }]);
		pushDbResult([publicAgent, contactAgent]);

		const res = await app.request("/ada");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.agents.map((agent: { userId: string }) => agent.userId)).toEqual(["agent-public", "agent-contact"]);
	});
});

describe("GET /:slug/:username", () => {
	test("returns a visible agent profile", async () => {
		pushDbResult([organization]);
		pushDbResult([publicAgent]);

		const res = await app.request("/ada/public-bot");

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.organization.slug).toBe("ada");
		expect(body.agent).toMatchObject({ userId: "agent-public", username: "public-bot" });
		expect(body.agent).not.toHaveProperty("agentAuthId");
	});

	test("returns 404 for a hidden or missing agent profile", async () => {
		pushDbResult([organization]);
		pushDbResult([publicAgent]);

		const res = await app.request("/ada/private-bot");

		expect(res.status).toBe(404);
	});
});
