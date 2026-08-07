import { beforeEach, describe, expect, test, vi } from "vitest";

const autumnMocks = vi.hoisted(() => ({
	check: vi.fn(),
	getOrCreate: vi.fn(),
	track: vi.fn(),
}));

const insertChain = vi.hoisted(() => ({
	values: vi.fn(),
	onConflictDoUpdate: vi.fn(async () => undefined),
}));

vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@server/db", () => ({
	db: {
		insert: vi.fn(() => {
			insertChain.values.mockReturnValue({ onConflictDoUpdate: insertChain.onConflictDoUpdate });
			return { values: insertChain.values };
		}),
	},
}));
vi.mock("@server/db/schema", () => ({
	externalSyncJob: { kind: { name: "kind" }, subjectId: { name: "subjectId" }, version: { name: "version" } },
}));
vi.mock("drizzle-orm", () => ({
	sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
}));
vi.mock("autumn-js", () => ({
	Autumn: vi.fn(() => ({
		check: autumnMocks.check,
		customers: { getOrCreate: autumnMocks.getOrCreate },
		track: autumnMocks.track,
	})),
}));

const { canAddAgent, enqueueAgentBillingSync, getAgentBillingUsage, trackAgentBillingDifference } = await import(
	"@server/features/billing"
);

describe("agent billing enqueue", () => {
	test("upserts the reconciliation job pending with claim columns cleared", async () => {
		await enqueueAgentBillingSync("owner-1");

		expect(insertChain.values).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "agent_billing", subjectId: "owner-1" }),
		);
		const conflict = insertChain.onConflictDoUpdate.mock.calls[0]?.[0] as {
			set: Record<string, unknown>;
		};
		expect(conflict.set).toMatchObject({
			status: "pending",
			claimToken: null,
			claimedAt: null,
			claimExpiresAt: null,
		});
	});
});

describe("agent billing", () => {
	beforeEach(() => {
		autumnMocks.check.mockReset();
		autumnMocks.getOrCreate.mockReset();
		autumnMocks.track.mockReset();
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
