import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const billing = vi.hoisted(() => ({ customer: vi.fn() }));

vi.mock("@server/features/billing", () => ({
	autumn: { customers: { getOrCreate: billing.customer } },
	billingConfigured: () => Boolean(process.env.AUTUMN_SECRET_KEY),
	billingCustomerId: (scope: { userId: string; organizationId: string | null }) =>
		scope.organizationId ?? scope.userId,
}));

import { outboundRuleAccess, RULE_BILLING_TIMEOUT_MS } from "./billing";

const personal = { userId: "owner", organizationId: null };

const subscription = {
	planId: "standard",
	status: "active",
	addOn: false,
	pastDue: false,
	expiresAt: null as number | null,
	scope: "customer",
};

beforeEach(() => {
	vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
	vi.stubEnv("NODE_ENV", "production");
	billing.customer.mockReset().mockResolvedValue({ id: "owner", subscriptions: [subscription] });
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe("outbound rule paid-plan access", () => {
	it.each(["standard", "org"])("includes personal %s subscriptions regardless of pricing version", async (planId) => {
		billing.customer.mockResolvedValue({
			id: "owner",
			subscriptions: [{ ...subscription, planId, plan: { version: 1 } }],
		});
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included", organizationId: null });
		expect(billing.customer).toHaveBeenCalledWith({ customerId: "owner" }, expect.any(Object));
	});

	it("uses the organization customer and requires its Teams plan", async () => {
		const scope = { userId: "owner", organizationId: "organization" };
		billing.customer.mockResolvedValue({ id: "organization", subscriptions: [{ ...subscription, planId: "org" }] });
		expect(await outboundRuleAccess(scope)).toMatchObject({ status: "included", requiredPlanIds: ["org"] });
		expect(billing.customer).toHaveBeenCalledWith({ customerId: "organization" }, expect.any(Object));
		billing.customer.mockResolvedValue({ id: "organization", subscriptions: [subscription] });
		expect(await outboundRuleAccess(scope)).toMatchObject({ status: "upgrade_required" });
	});

	it.each([
		{ planId: "free" },
		{ planId: "unknown-paid-plan" },
		{ status: "scheduled" },
		{ pastDue: true },
		{ addOn: true },
		{ scope: "entity" },
		{ expiresAt: 1 },
	])("denies an ineligible subscription %j", async (change) => {
		billing.customer.mockResolvedValue({ id: "owner", subscriptions: [{ ...subscription, ...change }] });
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "upgrade_required" });
	});

	it("honors the paid period after scheduled cancellation and revokes at expiry", async () => {
		vi.useFakeTimers();
		const expiry = Date.now() + 60_000;
		billing.customer.mockResolvedValue({
			id: "owner",
			subscriptions: [{ ...subscription, canceledAt: Date.now(), expiresAt: expiry }],
		});
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
		vi.setSystemTime(expiry);
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "upgrade_required" });
	});

	it("checks fresh access after downgrade and restoration", async () => {
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
		billing.customer.mockResolvedValueOnce({ id: "owner", subscriptions: [] });
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "upgrade_required" });
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
	});

	it.each([
		{ id: null, subscriptions: [] },
		{ id: "someone-else", subscriptions: [subscription] },
		{ id: "owner" },
		{ id: "owner", subscriptions: [{ ...subscription, pastDue: "false" }] },
	])("fails closed on missing or mismatched evidence %j", async (customer) => {
		billing.customer.mockResolvedValue(customer);
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
	});

	it("reports billing outages without calling them a plan denial", async () => {
		billing.customer.mockRejectedValue(new Error("Unavailable"));
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
	});

	it("bounds the total wait and aborts a stalled billing request", async () => {
		vi.useFakeTimers();
		billing.customer.mockReturnValue(new Promise(() => {}));
		const pending = outboundRuleAccess(personal);
		await vi.advanceTimersByTimeAsync(RULE_BILLING_TIMEOUT_MS);
		expect(await pending).toMatchObject({ status: "billing_unavailable" });
		expect(billing.customer.mock.calls[0]?.[1].signal.aborted).toBe(true);
	});

	it("allows unconfigured local development while production fails closed", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "");
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
		vi.stubEnv("NODE_ENV", "development");
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
		expect(billing.customer).not.toHaveBeenCalled();
	});
});
