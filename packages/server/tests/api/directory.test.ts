import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];
let dbResults: DbResult[] = [];
let dbResultIndex = 0;
const whereArgs: unknown[] = [];

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function createChainableMock(): Record<string, unknown> {
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = dbResults[dbResultIndex++] ?? [];
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return createChainableMock();
		},
		apply(_target, _thisArg, args) {
			if (args.length && String(args[0]).includes("_op")) whereArgs.push(args[0]);
			return createChainableMock();
		},
	};
	return new Proxy(() => {}, handler) as unknown as Record<string, unknown>;
}

const mockDb = { select: vi.fn(() => createChainableMock()) };
vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("@/api/profiles", () => ({
	listVisibleOwnerAgents: vi.fn(async (owner: { id: string }) =>
		owner.id === "user-1"
			? [
					{
						userId: "agent-1",
						name: "Travel Bot",
						username: "travel",
						description: "travel planning",
						isPublic: true,
					},
				]
			: [],
	),
}));
vi.mock("@/db/schema", () => {
	const makeTable = (name: string, columns: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const column of columns) table[column] = { _col: `${name}.${column}` };
		return table;
	};
	return {
		user: makeTable("user", ["id", "name", "username", "image", "role", "banned", "agentDescription", "createdAt"]),
		organization: makeTable("organization", ["id", "name", "slug", "logo", "createdAt"]),
		agentOwnership: makeTable("agentOwnership", ["agentUserId", "ownerType", "ownerUserId", "ownerOrgId"]),
	};
});
vi.mock("drizzle-orm", () => {
	const op =
		(name: string) =>
		(...args: unknown[]) => ({ _op: name, args });
	return {
		and: op("and"),
		asc: op("asc"),
		count: () => ({ _op: "count" }),
		eq: op("eq"),
		ilike: op("ilike"),
		inArray: op("inArray"),
		isNull: op("isNull"),
		isNotNull: op("isNotNull"),
		ne: op("ne"),
		or: op("or"),
	};
});
vi.mock("@/lib/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: "viewer", role: "user" });
		c.set("agentSession", null);
		await next();
	},
}));
vi.mock("@/lib/validators", () => ({
	validationHook: (result: { success: boolean; issues?: Array<{ message: string }> }, c: { json: Function }) =>
		result.success ? undefined : c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400),
}));

const { default: directoryRouter } = await import("@/api/directory");
const app = new Hono().route("/", directoryRouter);

beforeEach(() => {
	dbResults = [];
	dbResultIndex = 0;
	whereArgs.length = 0;
	mockDb.select.mockClear();
});

describe("GET /directory", () => {
	test("returns principals with nested viewer-visible agents", async () => {
		pushDbResult([{ id: "user-1", name: "Alice", handle: "alice", image: null, createdAt: new Date("2025-01-01") }]);
		pushDbResult([{ id: "org-1", name: "Acme", handle: "acme", image: null, createdAt: new Date("2025-01-02") }]);
		pushDbResult([{ count: 1 }]);
		pushDbResult([{ count: 1 }]);
		const res = await app.request("/");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [
				{ type: "organization", id: "org-1", name: "Acme", handle: "acme", image: null, agents: [] },
				{
					type: "user",
					id: "user-1",
					name: "Alice",
					handle: "alice",
					image: null,
					agents: [
						{
							userId: "agent-1",
							name: "Travel Bot",
							username: "travel",
							handle: "alice/travel",
							description: "travel planning",
							isPublic: true,
						},
					],
				},
			],
			pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
		});
	});

	test("resolves an agent-only match to its owning principal", async () => {
		pushDbResult([{ ownerType: "user", ownerUserId: "user-1", ownerOrgId: null }]);
		pushDbResult([{ id: "user-1", name: "Alice", handle: "alice", image: null, createdAt: new Date("2025-01-01") }]);
		pushDbResult([]);
		pushDbResult([{ count: 1 }]);
		pushDbResult([{ count: 0 }]);
		const res = await app.request("/?q=travel");
		expect(res.status).toBe(200);
		expect((await res.json()).data[0]).toMatchObject({ id: "user-1", agents: [{ name: "Travel Bot" }] });
	});

	test("q actually reaches the search pipeline: the agent-match arm executes (regression: q was dropped by parsePaginationParams)", async () => {
		pushDbResult([], [], [], [{ count: 0 }], [{ count: 0 }]);
		const before = dbResultIndex;
		await app.request("/?q=travel");
		const withQ = dbResultIndex - before;

		pushDbResult([], [], [{ count: 0 }], [{ count: 0 }]);
		const betweenRuns = dbResultIndex;
		await app.request("/");
		const withoutQ = dbResultIndex - betweenRuns;

		// The agent-ownership match arm consumes one extra query only when q
		// survives to searchDirectory.
		expect(withQ).toBe(withoutQ + 1);
	});

	test("rejects an oversized query before querying the database", async () => {
		const res = await app.request(`/?q=${"x".repeat(257)}`);
		expect(res.status).toBe(400);
		expect(mockDb.select).not.toHaveBeenCalled();
	});
});
