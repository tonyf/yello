import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/lib/api-client", () => ({
	api: { legal: { status: { $get: mocks.status } } },
	parseApiResponse: (value: unknown) => value,
}));

import { ensureLegalAcceptance } from "./legal";

beforeEach(() => vi.resetAllMocks());

test("preserves the complete destination when published terms need acceptance", async () => {
	mocks.status.mockResolvedValue({ published: true, accepted: false });
	await expect(ensureLegalAcceptance("/device/authorize?user_code=ABC#device")).rejects.toMatchObject({
		options: { href: "/legal/accept?redirectTo=%2Fdevice%2Fauthorize%3Fuser_code%3DABC%23device" },
	});
});

test.each([
	{ published: false, accepted: false },
	{ published: true, accepted: true },
])("allows existing behavior for %j", async (status) => {
	mocks.status.mockResolvedValue(status);
	await expect(ensureLegalAcceptance("/dashboard")).resolves.toBeUndefined();
});

test.each(["/dashboard/billing", "/dashboard/account", "/dashboard/settings/security"])(
	"does not condition %s on acceptance or a working legal endpoint",
	async (path) => {
		await expect(ensureLegalAcceptance(path)).resolves.toBeUndefined();
		expect(mocks.status).not.toHaveBeenCalled();
	},
);

test("fails closed when legal status is unavailable", async () => {
	mocks.status.mockRejectedValue(new Error("Unavailable"));
	await expect(ensureLegalAcceptance("/dashboard")).rejects.toThrow("Unavailable");
});
