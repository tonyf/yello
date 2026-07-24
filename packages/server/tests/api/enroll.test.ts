import { APIError } from "better-auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let dbResults: unknown[][] = [];
let dbResultIndex = 0;

function chain() {
	let proxy: unknown;
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = dbResults[dbResultIndex++] ?? [];
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return () => proxy;
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy as Record<string, (...args: unknown[]) => unknown>;
}

const mockDb = {
	select: vi.fn(() => chain()),
	insert: vi.fn(() => chain()),
	transaction: vi.fn(async (callback: (tx: typeof mockDb) => unknown) => callback(mockDb)),
};
const mockVerifyApiKey = vi.hoisted(() => vi.fn());
const mockEnrollAgentInOrg = vi.hoisted(() => vi.fn());
const mockCanAddAgent = vi.hoisted(() => vi.fn());
const mockHasOrganizationPlan = vi.hoisted(() => vi.fn());
const mockTrackAgentDelta = vi.hoisted(() => vi.fn());

vi.mock("@server/db", () => ({ db: mockDb }));
vi.mock("@server/db/schema", () => ({ user: { id: {}, agentAuthId: {} } }));
vi.mock("drizzle-orm", () => ({ eq: (...args: unknown[]) => ({ args }) }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@server/features/auth/auth", () => ({
	auth: { api: { verifyApiKey: mockVerifyApiKey } },
	enrollAgentInOrg: mockEnrollAgentInOrg,
}));
vi.mock("@server/features/billing", () => ({
	canAddAgent: mockCanAddAgent,
	hasOrganizationPlan: mockHasOrganizationPlan,
	lockAndCheckAgentCreationQuota: mockCanAddAgent,
	trackAgentDelta: mockTrackAgentDelta,
}));
vi.mock("@server/infra/search", () => ({
	AgentSearchMutationError: class AgentSearchMutationError extends Error {},
	assertAgentSearchMutationSucceeded: vi.fn(),
	syncAgentDirectorySearchDocumentByUserId: vi.fn(async () => ({ ok: true, action: "upsert" })),
}));
vi.mock("@server/infra/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (body: unknown, status: number) => Response },
	) => (!result.success ? c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400) : undefined),
}));

const { default: enrollRouter } = await import("@server/api/enroll");
const app = new Hono().route("/", enrollRouter);

beforeEach(() => {
	vi.clearAllMocks();
	dbResults = [];
	dbResultIndex = 0;
	mockVerifyApiKey.mockResolvedValue({ valid: true, key: { referenceId: "org-1" } });
	mockHasOrganizationPlan.mockResolvedValue(true);
	mockCanAddAgent.mockResolvedValue(true);
	mockEnrollAgentInOrg.mockResolvedValue("agent-1");
});

function enroll() {
	return app.request("/", {
		method: "POST",
		headers: { "content-type": "application/json", "x-api-key": "yle_test" },
		body: JSON.stringify({ agentAuthId: "runtime-1", agentName: "Runtime One" }),
	});
}

describe("POST /enroll", () => {
	test("enforces the organization plan", async () => {
		mockHasOrganizationPlan.mockResolvedValue(false);
		const response = await enroll();
		expect(response.status).toBe(402);
		expect(mockEnrollAgentInOrg).not.toHaveBeenCalled();
	});

	test("enforces the account agent limit", async () => {
		mockCanAddAgent.mockResolvedValue(false);
		const response = await enroll();
		expect(response.status).toBe(402);
		expect(mockEnrollAgentInOrg).not.toHaveBeenCalled();
	});

	test("queues billing through the database without synchronous tracking", async () => {
		dbResults.push([]);
		const response = await enroll();
		expect(response.status).toBe(200);
		expect(mockEnrollAgentInOrg).toHaveBeenCalled();
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("returns invalid enrollment usernames as client errors", async () => {
		dbResults.push([]);
		mockEnrollAgentInOrg.mockRejectedValue(new APIError("BAD_REQUEST", { message: "Invalid username" }));

		const response = await enroll();

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "Invalid username" });
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});

	test("returns enrollment username conflicts as conflicts", async () => {
		dbResults.push([]);
		mockEnrollAgentInOrg.mockRejectedValue(new APIError("CONFLICT", { message: "Username is already taken" }));

		const response = await enroll();

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "Username is already taken" });
		expect(mockTrackAgentDelta).not.toHaveBeenCalled();
	});
});
