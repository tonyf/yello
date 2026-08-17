import { describe, expect, test, vi } from "vitest";

process.env.DATABASE_URL ??= "postgresql://yello:yello@127.0.0.1:1/yello";

vi.mock("@server/db", () => ({ db: {} }));

const { auth } = await import("../../src/features/auth/auth");

describe("human device authorization", () => {
	test("accepts the session token returned by the device flow as a bearer token", () => {
		expect(auth.options.plugins?.map((plugin) => plugin.id)).toContain("bearer");
	});
});
