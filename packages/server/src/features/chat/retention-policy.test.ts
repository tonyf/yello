import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const billing = vi.hoisted(() => ({ customer: vi.fn(), check: vi.fn() }));

vi.mock("@server/features/billing", () => ({
	autumn: { customers: { getOrCreate: billing.customer }, check: billing.check },
	billingConfigured: () => Boolean(process.env.AUTUMN_SECRET_KEY),
	billingCustomerId: (scope: { userId: string; organizationId: string | null }) =>
		scope.organizationId ?? scope.userId,
}));

import { chatRetentionPolicy, FREE_CHAT_RETENTION_SECONDS } from "./retention-policy";

const free = { ageSecs: 864000 };

const scopes = [
	{ userId: "owner", organizationId: null },
	{ userId: "peer", organizationId: null },
];

beforeEach(() => {
	vi.stubEnv("AUTUMN_SECRET_KEY", "synthetic");
	vi.stubEnv("NODE_ENV", "production");
	billing.customer.mockReset().mockImplementation(async ({ customerId }) => ({ id: customerId }));
	billing.check.mockReset().mockImplementation(async ({ customerId }) => ({ customerId, allowed: false, flag: null }));
});

afterEach(() => vi.unstubAllEnvs());

describe("conversation retention entitlement", () => {
	it("retains ten days when both participants are free", async () => {
		expect(FREE_CHAT_RETENTION_SECONDS).toBe(864000);
		expect(await chatRetentionPolicy(scopes)).toEqual(free);
	});
	it.each(["owner", "peer"])("retains both directions when %s is paid", async (paid) => {
		billing.check.mockImplementation(async ({ customerId, featureId }) => ({
			customerId,
			allowed: customerId === paid,
			flag: customerId === paid ? { featureId } : null,
		}));
		expect(await chatRetentionPolicy(scopes)).toEqual({ infinite: {} });
	});
	it("uses the organization subscription rather than the member's personal plan", async () => {
		billing.check.mockImplementation(async ({ customerId, featureId }) => ({
			customerId,
			allowed: true,
			flag: { featureId },
		}));
		expect(await chatRetentionPolicy([{ userId: "owner", organizationId: "team" }])).toEqual({ infinite: {} });
		expect(billing.check).toHaveBeenCalledWith(
			{ customerId: "team", featureId: "unlimited_chat_history" },
			expect.anything(),
		);
	});
	it("checks a shared billing scope once", async () => {
		await chatRetentionPolicy([scopes[0], scopes[0]]);
		expect(billing.check).toHaveBeenCalledOnce();
	});
	it("uses a fresh decision after upgrades and downgrades", async () => {
		expect(await chatRetentionPolicy(scopes)).toEqual(free);
		billing.check.mockResolvedValueOnce({
			customerId: "owner",
			allowed: true,
			flag: { featureId: "unlimited_chat_history" },
		});
		expect(await chatRetentionPolicy(scopes)).toEqual({ infinite: {} });
		expect(await chatRetentionPolicy(scopes)).toEqual(free);
	});
	it.each([
		{ customerId: "someone-else", allowed: false },
		{ customerId: "owner" },
		{ customerId: "owner", allowed: true, flag: null },
		{ customerId: "owner", allowed: true, flag: { featureId: "outbound_rules" } },
	])("never shortens retention on invalid billing evidence %j", async (result) => {
		billing.check.mockResolvedValueOnce(result);
		await expect(chatRetentionPolicy(scopes)).rejects.toMatchObject({ status: 503 });
	});
	it("preserves uncertainty on an outage unless the other participant has a verified grant", async () => {
		billing.check.mockRejectedValueOnce(new Error("unavailable"));
		await expect(chatRetentionPolicy(scopes)).rejects.toMatchObject({ status: 503 });
		billing.check
			.mockRejectedValueOnce(new Error("unavailable"))
			.mockResolvedValueOnce({ customerId: "peer", allowed: true, flag: { featureId: "unlimited_chat_history" } });
		expect(await chatRetentionPolicy(scopes)).toEqual({ infinite: {} });
	});
	it("uses a verified paid grant without waiting for a hung peer", async () => {
		billing.check.mockImplementation(({ customerId, featureId }) =>
			customerId === "owner"
				? Promise.resolve({ customerId, allowed: true, flag: { featureId } })
				: new Promise(() => {}),
		);
		expect(await chatRetentionPolicy(scopes)).toEqual({ infinite: {} });
	});
	it("bounds calls even when a provider ignores cancellation", async () => {
		const controller = new AbortController();
		billing.customer.mockImplementation(() => new Promise(() => {}));
		const result = chatRetentionPolicy(scopes, controller.signal);
		controller.abort(new Error("stopped"));
		await expect(result).rejects.toThrow("stopped");
	});
});
