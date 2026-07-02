import { beforeEach, describe, expect, test, vi } from "vitest";

// Chainable Drizzle mock — same pattern as tests/lib/authorization.test.ts.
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

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("@/db/schema", () => ({ member: {} }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { isOrgBillingManager, resolveBillingCustomerId } = await import("@/lib/billing");

describe("resolveBillingCustomerId", () => {
	test("uses the human user id as the personal Autumn customer id", async () => {
		await expect(resolveBillingCustomerId("user-1")).resolves.toBe("user-1");
	});
});

describe("isOrgBillingManager", () => {
	beforeEach(() => {
		dbResults = [];
		dbResultIndex = 0;
	});

	test("allows owners and admins", async () => {
		pushDbResult([{ role: "owner" }], [{ role: "admin" }]);
		await expect(isOrgBillingManager("org-1", "owner-1")).resolves.toBe(true);
		await expect(isOrgBillingManager("org-1", "admin-1")).resolves.toBe(true);
	});

	test("allows when one of several comma-separated roles qualifies", async () => {
		pushDbResult([{ role: "member,admin" }]);
		await expect(isOrgBillingManager("org-1", "user-1")).resolves.toBe(true);
	});

	test("denies plain members and non-members", async () => {
		pushDbResult([{ role: "member" }], []);
		await expect(isOrgBillingManager("org-1", "member-1")).resolves.toBe(false);
		await expect(isOrgBillingManager("org-1", "stranger")).resolves.toBe(false);
	});
});
