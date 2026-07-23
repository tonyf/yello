import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const autumnMocks = vi.hoisted(() => ({
	check: vi.fn(),
	getOrCreate: vi.fn(),
	track: vi.fn(),
}));

// Chainable Drizzle mock — same pattern as tests/lib/authorization.test.ts.
type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;
let dbOps: string[] = [];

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
			return () => {
				dbOps.push(String(prop));
				return new Proxy(() => {}, handler);
			};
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
vi.mock("@server/db/schema", () => ({
	agentOwnership: { ownerOrgId: {}, ownerType: {}, ownerUserId: {} },
	member: { organizationId: {}, role: {}, userId: {} },
	organization: { id: {} },
	user: { id: {} },
}));
vi.mock("@server/lib/platform/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("autumn-js", () => ({
	Autumn: vi.fn(() => ({
		check: autumnMocks.check,
		customers: { getOrCreate: autumnMocks.getOrCreate },
		track: autumnMocks.track,
	})),
}));

const {
	canAddAgent,
	getAgentBillingUsage,
	hasOrganizationPlan,
	isOrgBillingManager,
	lockAndCheckAgentCreationQuota,
	trackAgentBillingDifference,
} = await import("@server/lib/billing");

describe("hasOrganizationPlan", () => {
	beforeEach(() => {
		autumnMocks.check.mockReset();
		autumnMocks.getOrCreate.mockReset();
		delete process.env.AUTUMN_SECRET_KEY;
	});
	afterEach(() => {
		delete process.env.AUTUMN_SECRET_KEY;
	});

	test("fails open when billing is unconfigured", async () => {
		await expect(hasOrganizationPlan("org-1")).resolves.toBe(true);
		expect(autumnMocks.check).not.toHaveBeenCalled();
	});

	test("checks the organization feature for configured billing", async () => {
		process.env.AUTUMN_SECRET_KEY = "test-secret";
		autumnMocks.getOrCreate.mockResolvedValue({});
		autumnMocks.check.mockResolvedValue({ allowed: false });

		await expect(hasOrganizationPlan("org-1")).resolves.toBe(false);
		expect(autumnMocks.getOrCreate).toHaveBeenCalledWith({ customerId: "org-1" });
		expect(autumnMocks.check).toHaveBeenCalledWith({
			customerId: "org-1",
			featureId: "organization",
		});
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

describe("agent usage reconciliation adapter", () => {
	beforeEach(() => {
		dbResults = [];
		dbResultIndex = 0;
		dbOps = [];
		autumnMocks.check.mockReset();
		autumnMocks.getOrCreate.mockReset();
		autumnMocks.track.mockReset();
	});

	test("locks the owner and checks committed usage in the creation transaction", async () => {
		process.env.AUTUMN_SECRET_KEY = "test-secret";
		pushDbResult([{ id: "owner-1" }], [{ value: 1 }]);
		autumnMocks.getOrCreate.mockResolvedValue({ balances: { agents: { usage: 0 } } });
		autumnMocks.check.mockResolvedValue({ allowed: true });

		await expect(lockAndCheckAgentCreationQuota({ type: "user", userId: "owner-1" }, mockDb)).resolves.toBe(true);
		expect(dbOps).toContain("for");
		expect(autumnMocks.check).toHaveBeenCalledWith({
			customerId: "owner-1",
			featureId: "agents",
			requiredBalance: 2,
		});
		delete process.env.AUTUMN_SECRET_KEY;
	});

	test("includes committed but not yet reconciled agents in admission", async () => {
		process.env.AUTUMN_SECRET_KEY = "test-secret";
		autumnMocks.getOrCreate.mockResolvedValue({ balances: { agents: { usage: 1 } } });
		autumnMocks.check.mockResolvedValue({ allowed: false });

		await expect(canAddAgent("owner-1", 3)).resolves.toBe(false);
		expect(autumnMocks.check).toHaveBeenCalledWith({
			customerId: "owner-1",
			featureId: "agents",
			requiredBalance: 3,
		});
		delete process.env.AUTUMN_SECRET_KEY;
	});

	test("credits unreconciled deletes when admitting a replacement agent", async () => {
		process.env.AUTUMN_SECRET_KEY = "test-secret";
		autumnMocks.getOrCreate.mockResolvedValue({ balances: { agents: { usage: 1 } } });
		autumnMocks.check.mockResolvedValue({ allowed: true });

		await expect(canAddAgent("owner-1", 0)).resolves.toBe(true);
		expect(autumnMocks.check).toHaveBeenCalledWith({
			customerId: "owner-1",
			featureId: "agents",
			requiredBalance: 0,
		});
		delete process.env.AUTUMN_SECRET_KEY;
	});

	test("treats missing billing configuration as retryable reconciliation failure", async () => {
		delete process.env.AUTUMN_SECRET_KEY;
		await expect(getAgentBillingUsage("owner-1")).rejects.toThrow("not configured");
		await expect(
			trackAgentBillingDifference("owner-1", 1, { headers: { "Idempotency-Key": "retryable" } }),
		).rejects.toThrow("not configured");
	});

	test("reads absolute usage and forwards idempotency in RequestOptions headers", async () => {
		process.env.AUTUMN_SECRET_KEY = "test-secret";
		autumnMocks.getOrCreate.mockResolvedValue({ balances: { agents: { usage: 7 } } });
		autumnMocks.track.mockResolvedValue({});

		await expect(getAgentBillingUsage("owner-1")).resolves.toBe(7);
		await trackAgentBillingDifference("owner-1", -2, {
			headers: { "Idempotency-Key": "stable-key" },
		});

		expect(autumnMocks.track).toHaveBeenCalledWith(
			{ customerId: "owner-1", featureId: "agents", value: -2 },
			{ headers: { "Idempotency-Key": "stable-key" } },
		);
		delete process.env.AUTUMN_SECRET_KEY;
	});
});
