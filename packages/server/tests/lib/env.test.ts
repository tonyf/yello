import { validateEnv } from "@server/lib/platform/env";
import { afterEach, describe, expect, test, vi } from "vitest";

const REQUIRED_ENV = {
	DATABASE_URL: "postgres://localhost/yello",
	BETTER_AUTH_SECRET: "test-secret",
	BETTER_AUTH_URL: "https://api.yello.test",
	S2_BASIN: "test-basin",
	S2_ACCESS_TOKEN: "test-token",
	CHAT_MESSAGE_SIGNING_PRIVATE_JWK: '{"kty":"OKP"}',
	SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"),
} as const;

function stubRequiredEnv() {
	for (const [name, value] of Object.entries(REQUIRED_ENV)) {
		vi.stubEnv(name, value);
	}
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("validateEnv", () => {
	test("fails production startup when SECRETS_ENCRYPTION_KEY is missing", () => {
		stubRequiredEnv();
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", "");

		expect(() => validateEnv({ requireAll: true })).toThrow(
			"[env] Missing required environment variables: SECRETS_ENCRYPTION_KEY",
		);
	});

	test("accepts production startup when every required variable is configured", () => {
		stubRequiredEnv();

		expect(() => validateEnv({ requireAll: true })).not.toThrow();
	});

	test.each([
		"too-short",
		"!".repeat(43),
		`${"A".repeat(42)}B`,
	])("rejects a malformed production encryption key", (key) => {
		stubRequiredEnv();
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", key);

		expect(() => validateEnv({ requireAll: true })).toThrow(
			"SECRETS_ENCRYPTION_KEY must be base64url-encoded 32 bytes",
		);
	});

	test("accepts the webhook-worker profile with only its required variables", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.stubEnv("DATABASE_URL", REQUIRED_ENV.DATABASE_URL);
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", REQUIRED_ENV.SECRETS_ENCRYPTION_KEY);
		vi.stubEnv("BETTER_AUTH_SECRET", "");
		vi.stubEnv("BETTER_AUTH_URL", "");
		vi.stubEnv("S2_BASIN", "");
		vi.stubEnv("S2_ACCESS_TOKEN", "");
		vi.stubEnv("CHAT_MESSAGE_SIGNING_PRIVATE_JWK", "");

		expect(() => validateEnv({ profile: "webhook-worker", requireAll: true })).not.toThrow();
		expect(warn).not.toHaveBeenCalled();
	});

	test("rejects a missing webhook-worker encryption key", () => {
		vi.stubEnv("DATABASE_URL", REQUIRED_ENV.DATABASE_URL);
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", "");

		expect(() => validateEnv({ profile: "webhook-worker", requireAll: true })).toThrow(
			"[env] Missing required environment variables: SECRETS_ENCRYPTION_KEY",
		);
	});

	test("rejects an invalid webhook-worker encryption key", () => {
		vi.stubEnv("DATABASE_URL", REQUIRED_ENV.DATABASE_URL);
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", "too-short");

		expect(() => validateEnv({ profile: "webhook-worker", requireAll: true })).toThrow(
			"SECRETS_ENCRYPTION_KEY must be base64url-encoded 32 bytes",
		);
	});
});
