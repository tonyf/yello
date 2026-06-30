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
let currentSession: { id: string; userId: string; activeOrganizationId?: string | null } = {
	id: "session-1",
	userId: "human-1",
	activeOrganizationId: "org-1",
};

const mockGetBillingSummary = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const mockResolveBillingCustomerId = vi.fn<(...args: unknown[]) => Promise<string | null>>();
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
	currentSession = { id: "session-1", userId: "human-1", activeOrganizationId: "org-1" };
	mockGetBillingSummary.mockResolvedValue(FREE_SUMMARY);
	mockResolveBillingCustomerId.mockResolvedValue("owner-org-1");
	mockIsOrgMember.mockResolvedValue(true);
});

describe("GET /summary", () => {
	test("returns the billing summary for the active organization", async () => {
		const res = await app.request("/summary");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ organizationId: "org-1", ...FREE_SUMMARY });
		expect(mockGetBillingSummary).toHaveBeenCalledWith("org-1");
		// Membership is confirmed before trusting the active org.
		expect(mockIsOrgMember).toHaveBeenCalledWith("org-1", "human-1");
		// Active org is used directly; no owner-org lookup needed.
		expect(mockResolveBillingCustomerId).not.toHaveBeenCalled();
	});

	test("ignores a stale active org the caller no longer belongs to", async () => {
		// Collaborator removed mid-session: their session still carries org-1, but
		// they are no longer a member, so we fall back to their owner org.
		mockIsOrgMember.mockResolvedValue(false);

		const res = await app.request("/summary");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ organizationId: "owner-org-1", ...FREE_SUMMARY });
		expect(mockIsOrgMember).toHaveBeenCalledWith("org-1", "human-1");
		expect(mockResolveBillingCustomerId).toHaveBeenCalledWith("human-1");
		expect(mockGetBillingSummary).toHaveBeenCalledWith("owner-org-1");
	});

	test("falls back to the owner organization when no org is active", async () => {
		currentSession = { id: "session-1", userId: "human-1", activeOrganizationId: null };

		const res = await app.request("/summary");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ organizationId: "owner-org-1", ...FREE_SUMMARY });
		expect(mockResolveBillingCustomerId).toHaveBeenCalledWith("human-1");
		expect(mockGetBillingSummary).toHaveBeenCalledWith("owner-org-1");
	});

	test("rejects agent callers", async () => {
		currentUser = { id: "agent-1", name: "Agent", email: "agent@example.com", role: "agent" };

		const res = await app.request("/summary");

		expect(res.status).toBe(403);
		expect(mockGetBillingSummary).not.toHaveBeenCalled();
	});

	test("returns 404 when no billing organization can be resolved", async () => {
		currentSession = { id: "session-1", userId: "human-1", activeOrganizationId: null };
		mockResolveBillingCustomerId.mockResolvedValue(null);

		const res = await app.request("/summary");

		expect(res.status).toBe(404);
		expect(mockGetBillingSummary).not.toHaveBeenCalled();
	});
});
