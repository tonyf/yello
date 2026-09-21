import { describe, expect, it } from "vitest";
import config, { free, org, outboundRules, standard, unlimitedChatHistory } from "./autumn.config";

describe("outbound rules entitlement catalog", () => {
	it("grants unlimited public agents on every plan, including Free", () => {
		for (const plan of [free, standard, org]) {
			expect(plan.items).toContainEqual({ featureId: "agents", unlimited: true });
		}

		expect(free.price).toBeUndefined();
	});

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
	it("includes unlimited chat history only on paid plans", () => {
		expect(unlimitedChatHistory).toMatchObject({ id: "unlimited_chat_history", type: "boolean" });
		expect(config.features).toContain(unlimitedChatHistory);

		for (const plan of [standard, org])
			expect(plan.items).toContainEqual(expect.objectContaining({ featureId: unlimitedChatHistory.id }));
		expect(free.items).not.toContainEqual(expect.objectContaining({ featureId: unlimitedChatHistory.id }));
	});
});
