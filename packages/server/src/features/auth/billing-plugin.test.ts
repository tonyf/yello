import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	member: vi.fn(),
	purchase: vi.fn(),
	update: vi.fn(),
	portal: vi.fn(),
	seats: vi.fn(),
	openScope: vi.fn(),
	accepted: vi.fn(),
}));

vi.mock("@server/features/billing-closure", () => ({ requireOpenBillingScope: mocks.openScope }));

vi.mock("@server/features/legal", () => ({
	hasAcceptedTerms: mocks.accepted,
	legalScope: (userId: string, organizationId?: string) => ({
		scopeId: organizationId ?? userId,
		scopeType: organizationId ? "organization" : "user",
	}),
}));

vi.mock("better-auth/api", async (original) => ({
	...(await original<typeof import("better-auth/api")>()),
	getSessionFromCtx: mocks.session,
}));

vi.mock("@server/db", () => {
	const tx = { query: { member: { findFirst: mocks.member } } };

	return { db: { ...tx, transaction: (fn: (tx: unknown) => unknown) => fn(tx) } };
});

vi.mock("@server/features/billing", () => ({
	autumn: { billing: { attach: mocks.purchase, update: mocks.update, openCustomerPortal: mocks.portal } },
}));

vi.mock("@server/features/organization-seats", () => ({ requireSeatPurchase: mocks.seats }));

import { billingPlugin } from "./billing-plugin";

const endpoints = billingPlugin().endpoints;

const body = { planId: "org" as const, featureQuantities: [{ featureId: "seats" as const, quantity: 3 }] };

const context = {} as never;

beforeEach(() => {
	vi.resetAllMocks();
	mocks.accepted.mockResolvedValue(true);
	mocks.session.mockResolvedValue({ user: { id: "user-1" }, session: { activeOrganizationId: "org-1" } });
	mocks.member.mockResolvedValue({ role: "owner" });
	mocks.purchase.mockResolvedValue({ checkoutUrl: null });
	mocks.update.mockResolvedValue({ checkoutUrl: null });
});

describe("authorized seat purchases", () => {
	it("requires assent for the actual purchasing scope", async () => {
		mocks.accepted.mockResolvedValue(false);
		await expect(endpoints.attach({ body, context })).rejects.toMatchObject({ status: "FORBIDDEN" });
		expect(mocks.accepted).toHaveBeenCalledWith({ scopeId: "org-1", scopeType: "organization" });
		expect(mocks.purchase).not.toHaveBeenCalled();
	});
	it("blocks new purchases after closure begins", async () => {
		mocks.openScope.mockRejectedValue(new Error("Account closure is pending"));
		await expect(endpoints.attach({ body, context })).rejects.toThrow("Account closure is pending");
		expect(mocks.openScope).toHaveBeenCalledWith(expect.anything(), "org-1");
		expect(mocks.purchase).not.toHaveBeenCalled();
	});
	it.each(["attach", "updateSubscription"] as const)(
		"checks the member count before %s and derives customer from session",
		async (operation) => {
			await endpoints[operation]({ body, context });
			expect(mocks.seats).toHaveBeenCalledWith(expect.anything(), "org-1", 3);
			const provider = operation === "attach" ? mocks.purchase : mocks.update;
			expect(provider).toHaveBeenCalledWith({ ...body, customerId: "org-1" });
			expect(mocks.seats.mock.invocationCallOrder[0]).toBeLessThan(provider.mock.invocationCallOrder[0] ?? 0);
		},
	);
	it.each([null, { role: "member" }])("rejects non-admin or stale membership: %j", async (membership) => {
		mocks.member.mockResolvedValue(membership);
		await expect(endpoints.attach({ body, context })).rejects.toMatchObject({ status: "FORBIDDEN" });
		expect(mocks.purchase).not.toHaveBeenCalled();
	});
	it("requires authentication", async () => {
		mocks.session.mockResolvedValue(null);
		await expect(endpoints.attach({ body, context })).rejects.toMatchObject({ status: "UNAUTHORIZED" });
	});
	it("requires explicit seats even on initial activation", async () => {
		await expect(endpoints.attach({ body: { planId: "org" }, context })).rejects.toMatchObject({
			status: "BAD_REQUEST",
		});
		expect(mocks.purchase).not.toHaveBeenCalled();
	});
	it("does not submit a purchase when member count exceeds the requested seats", async () => {
		mocks.seats.mockRejectedValue(new Error("Too few seats"));
		await expect(endpoints.updateSubscription({ body, context })).rejects.toThrow("Too few seats");
		expect(mocks.update).not.toHaveBeenCalled();
	});
	it("rejects non-Teams organization plans", async () => {
		await expect(endpoints.attach({ body: { planId: "free" }, context })).rejects.toMatchObject({
			status: "BAD_REQUEST",
		});
	});
	it("preserves personal purchases", async () => {
		mocks.session.mockResolvedValue({ user: { id: "user-1" }, session: {} });
		await endpoints.attach({ body: { planId: "standard" }, context });
		expect(mocks.purchase).toHaveBeenCalledWith({ customerId: "user-1", planId: "standard" });
		expect(mocks.seats).not.toHaveBeenCalled();
	});
	it("rejects member access to the billing portal", async () => {
		mocks.member.mockResolvedValue({ role: "member" });
		await expect(endpoints.openCustomerPortal({ body: {}, context })).rejects.toMatchObject({ status: "FORBIDDEN" });
		expect(mocks.portal).not.toHaveBeenCalled();
	});
	it("does not expose alternative mutation paths", () => {
		expect(endpoints).not.toHaveProperty("multiAttach");
		expect(endpoints).not.toHaveProperty("setupPayment");
	});
});
