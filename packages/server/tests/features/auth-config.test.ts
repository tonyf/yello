import { describe, expect, test, vi } from "vitest";

process.env.DATABASE_URL ??= "postgresql://yello:yello@127.0.0.1:1/yello";

vi.mock("@server/db", () => ({ db: {} }));

const { auth, rejectDirectProfileImageMutation } = await import("../../src/features/auth/auth");
const { stampDeviceSessionClientId } = await import("../../src/features/auth/device-sessions");

describe("human device authorization", () => {
	test("accepts the session token returned by the device flow as a bearer token", () => {
		expect(auth.options.plugins?.map((plugin) => plugin.id)).toContain("bearer");
	});

	test("declares clientId as a server-only session field", () => {
		const plugin = auth.options.plugins?.find((candidate) => candidate.id === "yello-session-fields");
		expect(plugin?.schema?.session?.fields?.clientId).toMatchObject({
			type: "string",
			required: false,
			input: false,
		});
	});

	test("wires device session stamping and the endpoint guard", () => {
		expect(auth.options.databaseHooks?.session?.create?.before).toBe(stampDeviceSessionClientId);
		expect(auth.options.hooks?.before).toBeDefined();
	});

	test.each(["/update-user", "/sign-up/email"])("rejects arbitrary image URLs on %s", (path) => {
		expect(() => rejectDirectProfileImageMutation(path, { image: "https://example.test/avatar.png" })).toThrow(
			"Use the Yello avatar upload API",
		);
	});
});
