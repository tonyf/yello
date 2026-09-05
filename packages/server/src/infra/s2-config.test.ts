import { S2Endpoints } from "@s2-dev/streamstore";
import { describe, expect, it } from "vitest";
import { getS2Config } from "./s2-config";

describe("S2 Lite configuration", () => {
	it("uses the persistent local service without a hosted token in development", () => {
		expect(getS2Config({})).toEqual({
			endpoint: "http://127.0.0.1:8080",
			basin: "yello-chats",
			accessToken: "ignored",
		});
	});

	it("requires an explicit production endpoint even when a hosted token exists", () => {
		expect(() =>
			getS2Config({ NODE_ENV: "production", S2_BASIN: "yello-chats", S2_ACCESS_TOKEN: "old-token" }),
		).toThrow("S2_BASIN_ENDPOINT is not configured");
	});

	it("accepts the private endpoint without a token and preserves the SDK API prefix", () => {
		const config = getS2Config({
			NODE_ENV: "production",
			S2_BASIN: "yello-chats",
			S2_BASIN_ENDPOINT: "http://s2-lite.railway.internal:8080/",
		});
		expect(config.accessToken).toBe("ignored");
		expect(new S2Endpoints({ basin: config.endpoint }).basinBaseUrl(config.basin)).toBe(
			"http://s2-lite.railway.internal:8080/v1",
		);
	});

	it("allows an explicit hosted endpoint and token for rollback", () => {
		const config = getS2Config({
			S2_BASIN_ENDPOINT: "https://yello-prod.b.s2.dev/v1",
			S2_BASIN: "yello-prod",
			S2_ACCESS_TOKEN: "hosted-token",
		});
		expect(config.accessToken).toBe("hosted-token");
		expect(config.endpoint).toBe("https://yello-prod.b.s2.dev/v1");
	});

	it.each([
		"ftp://store",
		"http://user:secret@store",
		"http://store?token=secret",
		"http://store#fragment",
		"store",
	])("rejects invalid endpoint %s without exposing its value", (endpoint) => {
		expect(() => getS2Config({ S2_BASIN_ENDPOINT: endpoint })).toThrow(/S2_BASIN_ENDPOINT must/);
	});

	it.each([
		"short",
		"UPPERCASE",
		"-yello-chats",
		"yello-chats-",
		"a".repeat(49),
	])("rejects invalid basin %s", (basin) => {
		expect(() => getS2Config({ S2_BASIN: basin })).toThrow(/S2_BASIN must/);
	});
});
