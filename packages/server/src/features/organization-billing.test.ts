import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getOrCreate: vi.fn(), check: vi.fn(), warn: vi.fn() }));

vi.mock("@server/features/billing", () => ({
	autumn: { customers: { getOrCreate: mocks.getOrCreate }, check: mocks.check },
}));

vi.mock("@server/infra/logger", () => ({ logger: { warn: mocks.warn } }));

import {
	getOrganizationCreationStatus,
	ORGANIZATION_BILLING_TIMEOUT_MS,
	organizationCreationAccess,
} from "./organization-billing";

const user = { id: "personal-user", name: "Owner", email: "owner@example.test" };

const granted = { customerId: user.id, allowed: true, flag: { featureId: "organization" } };

describe("organization creation billing access", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.stubEnv("AUTUMN_SECRET_KEY", "configured-test-key");
		vi.stubEnv("NODE_ENV", "production");
		mocks.getOrCreate.mockResolvedValue({ id: user.id });
		mocks.check.mockResolvedValue(granted);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});

	it("creates a missing personal customer before checking the stable organization feature", async () => {
		expect(await organizationCreationAccess(user)).toEqual({
			configured: true,
			available: true,
			allowed: true,
			requiredPlanId: "org",
		});
		expect(mocks.getOrCreate).toHaveBeenCalledWith(
			{ customerId: user.id, name: user.name, email: user.email },
			expect.any(Object),
		);
		expect(mocks.check).toHaveBeenCalledWith({ customerId: user.id, featureId: "organization" }, expect.any(Object));
		expect(mocks.getOrCreate.mock.invocationCallOrder[0]).toBeLessThan(mocks.check.mock.invocationCallOrder[0] ?? 0);
	});
	it("ignores an active organization or supplied billing customer identity", async () => {
		await organizationCreationAccess({
			...user,
			activeOrganizationId: "other-org",
			customerId: "other-customer",
		} as typeof user);
		expect(mocks.check.mock.calls[0]?.[0].customerId).toBe(user.id);
		expect(mocks.getOrCreate.mock.calls[0]?.[0].customerId).toBe(user.id);
	});
	it("provides the agreed endpoint status from a personal user ID", async () => {
		expect(await getOrganizationCreationStatus(user.id)).toEqual({
			configured: true,
			available: true,
			allowed: true,
			requiredPlanId: "org",
		});
		expect(mocks.check.mock.calls[0]?.[0].customerId).toBe(user.id);
	});
	it("reports an available denial for a personal customer without the Org entitlement", async () => {
		mocks.check.mockResolvedValue({ customerId: user.id, allowed: false, flag: null });
		expect(await organizationCreationAccess(user)).toEqual({
			configured: true,
			available: true,
			allowed: false,
			requiredPlanId: "org",
		});
		expect(mocks.warn).not.toHaveBeenCalled();
	});
	it.each(["getOrCreate", "check"] as const)("fails closed when %s throws", async (operation) => {
		mocks[operation].mockRejectedValue(new Error("Provider outage"));
		expect(await organizationCreationAccess(user)).toEqual({
			configured: true,
			available: false,
			allowed: false,
			requiredPlanId: "org",
		});
	});
	it("rejects Autumn's synthetic check fail-open response", async () => {
		mocks.check.mockResolvedValue({ allowed: true, customerId: null, balance: null, flag: null });
		expect(await organizationCreationAccess(user)).toMatchObject({ available: false, allowed: false });
	});
	it("rejects Autumn's synthetic customer fail-open response before checking", async () => {
		mocks.getOrCreate.mockResolvedValue({ id: null });
		expect(await organizationCreationAccess(user)).toMatchObject({ available: false, allowed: false });
		expect(mocks.check).not.toHaveBeenCalled();
	});
	it.each([
		{ customerId: "other-user", allowed: true, flag: { featureId: "organization" } },
		{ customerId: user.id, allowed: true, flag: { featureId: "other-feature" } },
		{ customerId: user.id, allowed: true, flag: null },
	])("rejects mismatched or missing grant evidence %j", async (result) => {
		mocks.check.mockResolvedValue(result);
		expect(await organizationCreationAccess(user)).toMatchObject({ available: false, allowed: false });
	});
	it.each(["getOrCreate", "check"] as const)("bounds total wait and aborts a stalled %s", async (operation) => {
		vi.useFakeTimers();
		mocks[operation].mockReturnValue(new Promise(() => {}));
		const pending = organizationCreationAccess(user);
		await vi.advanceTimersByTimeAsync(ORGANIZATION_BILLING_TIMEOUT_MS);
		expect(await pending).toMatchObject({ available: false, allowed: false });
		expect(mocks[operation].mock.calls[0]?.[1].signal.aborted).toBe(true);
	});
	it("does not start a check if customer creation finishes after the deadline", async () => {
		vi.useFakeTimers();
		let finish!: (value: { id: string }) => void;
		mocks.getOrCreate.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const pending = organizationCreationAccess(user);
		await vi.advanceTimersByTimeAsync(ORGANIZATION_BILLING_TIMEOUT_MS);
		expect(await pending).toMatchObject({ available: false, allowed: false });
		finish({ id: user.id });
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.check).not.toHaveBeenCalled();
	});
	it("explicitly permits unconfigured development without contacting Autumn", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "");
		vi.stubEnv("NODE_ENV", "development");
		expect(await organizationCreationAccess(user)).toEqual({
			configured: false,
			available: true,
			allowed: true,
			requiredPlanId: "org",
		});
		expect(mocks.getOrCreate).not.toHaveBeenCalled();
		expect(mocks.check).not.toHaveBeenCalled();
	});
	it("does not permit unconfigured production", async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "");
		expect(await organizationCreationAccess(user)).toEqual({
			configured: false,
			available: false,
			allowed: false,
			requiredPlanId: "org",
		});
		expect(mocks.check).not.toHaveBeenCalled();
	});
});
