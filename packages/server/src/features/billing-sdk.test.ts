import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Keep the actual Autumn client and its hooks; this test never opens a database.
vi.mock("@server/db", () => ({ db: {} }));

describe("shared Autumn client outage policy", () => {
	let autumn: (typeof import("./billing"))["autumn"];
	const fetchMock = vi.fn();
	beforeAll(async () => {
		vi.stubEnv("AUTUMN_SECRET_KEY", "test-key-never-sent");
		vi.stubGlobal("fetch", fetchMock);
		({ autumn } = await import("./billing"));
	});
	afterAll(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});
	it("rejects a provider 503 through the real SDK instead of returning allowed:true", async () => {
		fetchMock.mockReset().mockResolvedValue(
			new Response(JSON.stringify({ message: "Unavailable" }), {
				status: 503,
				headers: { "content-type": "application/json" },
			}),
		);
		await expect(
			autumn.check({ customerId: "owner", featureId: "agents", requiredBalance: 0 }),
		).rejects.toBeDefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
	it("rejects the provider's HTTP 202 fail-open response", async () => {
		fetchMock.mockReset().mockResolvedValue(
			new Response(JSON.stringify({ allowed: true, customer_id: "owner", balance: null, flag: null }), {
				status: 202,
				headers: { "content-type": "application/json" },
			}),
		);
		await expect(
			autumn.check({ customerId: "owner", featureId: "agents", requiredBalance: 0 }),
		).rejects.toBeDefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
	it("returns the native boolean feature decision through the real SDK", async () => {
		fetchMock.mockReset().mockResolvedValue(
			Response.json({
				allowed: true,
				customer_id: "owner",
				balance: null,
				flag: { id: "entitlement", feature_id: "outbound_rules", plan_id: "standard", expires_at: null },
			}),
		);
		expect(await autumn.check({ customerId: "owner", featureId: "outbound_rules" })).toMatchObject({
			allowed: true,
			customerId: "owner",
			flag: { featureId: "outbound_rules" },
		});
		expect(fetchMock).toHaveBeenCalledOnce();
		const request = fetchMock.mock.calls[0]?.[0];
		expect(request).toBeInstanceOf(Request);
		expect(new URL(request.url).pathname).toBe("/v1/balances.check");
		expect(await request.clone().json()).toMatchObject({ customer_id: "owner", feature_id: "outbound_rules" });
	});
});
