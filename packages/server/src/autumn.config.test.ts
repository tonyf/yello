import { describe, expect, it } from "vitest";
import config, { free, org, outboundRules, standard } from "./autumn.config";

describe("outbound rules entitlement catalog", () => {
	it("includes outbound rules in both paid plans and excludes Free", () => {
		expect(outboundRules).toMatchObject({ id: "outbound_rules", type: "boolean" });
		expect(config.features).toContain(outboundRules);

		for (const plan of [standard, org])
			expect(plan.items).toContainEqual(expect.objectContaining({ featureId: outboundRules.id }));
		expect(free.items).not.toContainEqual(expect.objectContaining({ featureId: outboundRules.id }));
	});

	it("adds the entitlement without changing prices or Teams seat allowances", () => {
		expect(standard.price).toEqual({ amount: 10, interval: "month" });
		expect(org.price).toEqual({ amount: 30, interval: "month" });
		expect(org.items).toContainEqual({
			featureId: "seats",
			included: 3,
			price: { amount: 10, interval: "month", billingMethod: "prepaid" },
		});
	});
});
