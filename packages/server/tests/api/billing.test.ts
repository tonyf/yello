import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks — declared before importing the router
// ---------------------------------------------------------------------------

let currentUser: { id: string; name: string; email: string; role?: string } = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
};
let currentSession: { id: string; userId: string } = {
	id: "session-1",
	userId: "human-1",
};

const mockGetBillingSummary = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockResolveBillingCustomerId = vi.fn<(...args: unknown[]) => Promise<string>>();
const mockIsOrgMember = vi.fn<(...args: unknown[]) => Promise<boolean>>();

vi.mock("dotenv/config", () => ({}));

vi.mock("@/lib/auth", () => ({
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", currentSession);
		c.set("agentSession", null);
		await next();
	}),
}));

vi.mock("@/lib/billing", () => ({
	getBillingSummary: (...args: unknown[]) => mockGetBillingSummary(...args),
	resolveBillingCustomerId: (...args: unknown[]) => mockResolveBillingCustomerId(...args),
	isOrgMember: (...args: unknown[]) => mockIsOrgMember(...args),
}));

const { default: billingRouter } = await import("@/api/billing");
const app = new Hono().route("/", billingRouter);

const FREE_SUMMARY = {
	enabled: true,
	available: true,
	plan: { id: "free", name: "Free" },
	agents: { used: 1, granted: 1, remaining: 0, unlimited: false },
	webhooks: false,
};

beforeEach(() => {
	vi.clearAllMocks();
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	currentSession = { id: "session-1", userId: "human-1" };
	mockGetBillingSummary.mockResolvedValue(FREE_SUMMARY);
	mockResolveBillingCustomerId.mockResolvedValue("human-1");
	mockIsOrgMember.mockResolvedValue(true);
});

describe("GET /summary", () => {
	test("returns the personal billing summary by default", async () => {
		const res = await app.request("/summary");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ scope: { type: "personal" }, ...FREE_SUMMARY });
		expect(mockResolveBillingCustomerId).toHaveBeenCalledWith("human-1");
		expect(mockGetBillingSummary).toHaveBeenCalledWith("human-1");
		expect(mockIsOrgMember).not.toHaveBeenCalled();
	});

	test("treats scope=personal as the personal billing summary", async () => {
		const res = await app.request("/summary?scope=personal");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ scope: { type: "personal" }, ...FREE_SUMMARY });
		expect(mockResolveBillingCustomerId).toHaveBeenCalledWith("human-1");
		expect(mockGetBillingSummary).toHaveBeenCalledWith("human-1");
	});

	test("returns an organization billing summary when the caller is a member", async () => {
		const res = await app.request("/summary?scope=org-1");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ scope: { type: "organization", organizationId: "org-1" }, ...FREE_SUMMARY });
		expect(mockIsOrgMember).toHaveBeenCalledWith("org-1", "human-1");
		expect(mockGetBillingSummary).toHaveBeenCalledWith("org-1");
		expect(mockResolveBillingCustomerId).not.toHaveBeenCalled();
	});

	test("rejects organization scope when the caller is not a member", async () => {
		mockIsOrgMember.mockResolvedValue(false);

		const res = await app.request("/summary?scope=org-1");

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "You do not have access to this billing scope" });
		expect(mockIsOrgMember).toHaveBeenCalledWith("org-1", "human-1");
		expect(mockGetBillingSummary).not.toHaveBeenCalled();
	});

	test("rejects agent callers", async () => {
		currentUser = { id: "agent-1", name: "Agent", email: "agent@example.com", role: "agent" };

		const res = await app.request("/summary");

		expect(res.status).toBe(403);
		expect(mockGetBillingSummary).not.toHaveBeenCalled();
	});
});
