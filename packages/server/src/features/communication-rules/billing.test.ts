import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const billing = vi.hoisted(() => ({ customer: vi.fn(), check: vi.fn() }));

vi.mock("@server/features/billing", () => ({
	autumn: { customers: { getOrCreate: billing.customer }, check: billing.check },
	billingConfigured: () => Boolean(process.env.AUTUMN_SECRET_KEY),
	billingCustomerId: (scope: { userId: string; organizationId: string | null }) =>
		scope.organizationId ?? scope.userId,
}));

import { outboundRuleAccess, RULE_BILLING_TIMEOUT_MS } from "./billing";

const personal = { userId: "owner", organizationId: null };

const granted = {
	customerId: "owner",
	allowed: true,
	flag: { featureId: "outbound_rules", planId: "custom-paid-plan" },
};

beforeEach(() => {
	vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic-test-key");
	vi.stubEnv("NODE_ENV", "production");
	billing.customer.mockReset().mockResolvedValue({ id: "owner" });
	billing.check.mockReset().mockResolvedValue(granted);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("outbound rule feature access", () => {
	it("uses Autumn's boolean entitlement without interpreting plan or subscription details", async () => {
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included", organizationId: null });
		expect(billing.customer).toHaveBeenCalledWith({ customerId: "owner" }, expect.any(Object));
		expect(billing.check).toHaveBeenCalledWith(
			{ customerId: "owner", featureId: "outbound_rules" },
			expect.any(Object),
		);
		expect(billing.customer.mock.invocationCallOrder[0]).toBeLessThan(billing.check.mock.invocationCallOrder[0]);
	});

	it("checks the organization customer independently of the owner's personal entitlement", async () => {
		billing.customer.mockResolvedValue({ id: "organization" });
		billing.check.mockResolvedValue({ customerId: "organization", allowed: false, flag: null });
		expect(await outboundRuleAccess({ userId: "owner", organizationId: "organization" })).toMatchObject({
			status: "upgrade_required",
			requiredPlanIds: ["org"],
		});
		expect(billing.check).toHaveBeenCalledWith(
			{ customerId: "organization", featureId: "outbound_rules" },
			expect.any(Object),
		);
	});

	it("uses fresh feature access after downgrade and restoration", async () => {
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
		billing.check.mockResolvedValueOnce({ customerId: "owner", allowed: false, flag: null });
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "upgrade_required" });
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
		expect(billing.check).toHaveBeenCalledTimes(3);
	});

	it.each([
		{ ...granted, customerId: null },
		{ ...granted, customerId: "someone-else" },
		{ ...granted, flag: null },
		{ ...granted, flag: { featureId: "organization" } },
	])("fails closed on synthetic or mismatched entitlement evidence %j", async (response) => {
		billing.check.mockResolvedValue(response);
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
	});

	it("never checks another customer's entitlements", async () => {
		billing.customer.mockResolvedValue({ id: "someone-else" });
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
		expect(billing.check).not.toHaveBeenCalled();
	});

	it.each(["customer", "check"] as const)(
		"reports %s outages without treating them as a plan denial",
		async (method) => {
			billing[method].mockRejectedValue(new Error("Unavailable"));
			expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
		},
	);

	it("shares one deadline across customer creation and the native check", async () => {
		const controller = new AbortController();
		const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
		billing.check.mockImplementation(
			(_input, { signal }) =>
				new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
		);
		const pending = outboundRuleAccess(personal);
		await vi.waitFor(() => expect(billing.check).toHaveBeenCalledOnce());
		controller.abort();
		expect(await pending).toMatchObject({ status: "billing_unavailable" });
		expect(deadline).toHaveBeenCalledWith(RULE_BILLING_TIMEOUT_MS);
		expect(billing.customer.mock.calls[0]?.[1].signal).toBe(billing.check.mock.calls[0]?.[1].signal);
	});

	it("allows unconfigured local development while production fails closed", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "");
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "billing_unavailable" });
		vi.stubEnv("NODE_ENV", "development");
		expect(await outboundRuleAccess(personal)).toMatchObject({ status: "included" });
		expect(billing.check).not.toHaveBeenCalled();
	});
});
