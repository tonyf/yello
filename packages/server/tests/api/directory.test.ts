import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];

let currentUser: { id: string; role: string | null } | null = { id: "runtime-1", role: "agent" };
let dbResults: DbResult[] = [];
let dbResultIndex = 0;
const whereArgs: unknown[] = [];

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function resetDbResults() {
	dbResults = [];
	dbResultIndex = 0;
	whereArgs.length = 0;
}

function nextDbResult(): DbResult {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex += 1;
	return result;
}

function createChainableMock(method?: string): Record<string, unknown> {
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return createChainableMock(String(prop));
		},
		apply(_target, _thisArg, args) {
			if (method === "where") whereArgs.push(args[0]);
			return createChainableMock();
		},
	};
	return new Proxy(() => {}, handler) as unknown as Record<string, unknown>;
}

const mockDb = {
	select: vi.fn(() => createChainableMock()),
};

vi.mock("@/db", () => ({ db: mockDb }));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, columns: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const column of columns) table[column] = { _col: `${name}.${column}` };
		return table;
	};

	return {
		user: makeTable("user", ["id", "name", "username", "image", "role", "banned", "isPublic"]),
		organization: makeTable("organization", ["id", "name", "slug", "logo"]),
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
		ne: op("ne"),
		or: op("or"),
	};
});

vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: vi.fn(() => false),
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		if (!currentUser) return;
		c.set("user", currentUser);
		c.set("session", { id: "session-1", userId: currentUser.id });
		c.set("agentSession", null);
		await next();
	},
}));

vi.mock("@/lib/agent-ownership", () => ({ canManageAgent: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock("@/lib/search", () => ({
	DirectoryCursorError: class extends Error {},
	MAX_DIRECTORY_CURSOR_BYTES: 4096,
	resolveDirectorySource: vi.fn(),
	searchDirectoryAgents: vi.fn(),
}));
vi.mock("@/lib/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (body: unknown, status: number) => Response },
	) => (result.success ? undefined : c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400)),
}));

const { default: directoryRouter } = await import("@/api/directory");

const app = new Hono().route("/", directoryRouter);

beforeEach(() => {
	resetDbResults();
	mockDb.select.mockClear();
	currentUser = { id: "runtime-1", role: "agent" };
});

describe("GET /principals", () => {
	test("returns uniform human and organization rows while filtering agents and banned users", async () => {
		pushDbResult([{ type: "user", id: "user-1", name: "Alice", handle: "alice", image: "alice.png" }]);
		pushDbResult([{ type: "organization", id: "org-1", name: "Acme", handle: "acme", image: "acme.png" }]);
		pushDbResult([{ count: 1 }]);
		pushDbResult([{ count: 1 }]);
		pushDbResult([
			{ ownerType: "user", ownerUserId: "user-1", ownerOrgId: null, count: 2 },
			{ ownerType: "organization", ownerUserId: null, ownerOrgId: "org-1", count: 0 },
		]);

		const res = await app.request("/principals");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: [
				{ type: "organization", id: "org-1", name: "Acme", handle: "acme", image: "acme.png", publicAgentCount: 0 },
				{ type: "user", id: "user-1", name: "Alice", handle: "alice", image: "alice.png", publicAgentCount: 2 },
			],
			pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
		});
		expect(whereArgs.some((condition) => JSON.stringify(condition).includes('"agent"'))).toBe(true);
		expect(whereArgs.some((condition) => JSON.stringify(condition).includes("user.banned"))).toBe(true);
	});

	test("returns an empty-q browsable listing with deterministic pagination", async () => {
		pushDbResult([
			{ type: "user", id: "user-a", name: "Alice", handle: "alice", image: null },
			{ type: "user", id: "user-c", name: "Charlie", handle: "charlie", image: null },
		]);
		pushDbResult([{ type: "organization", id: "org-b", name: "Beta", handle: "beta", image: null }]);
		pushDbResult([{ count: 2 }]);
		pushDbResult([{ count: 1 }]);
		pushDbResult([{ ownerType: "organization", ownerUserId: null, ownerOrgId: "org-b", count: 1 }]);

		const res = await app.request("/principals?page=2&pageSize=1");

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			data: [{ type: "organization", id: "org-b", name: "Beta", publicAgentCount: 1 }],
			pagination: { page: 2, pageSize: 1, total: 3, totalPages: 3 },
		});
	});

	test("rejects an oversized query before querying the database", async () => {
		const res = await app.request(`/principals?q=${"x".repeat(257)}`);

		expect(res.status).toBe(400);
		expect(mockDb.select).not.toHaveBeenCalled();
	});
});
