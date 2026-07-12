import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@sentry/bun", () => ({
	init: vi.fn(),
	captureException: vi.fn(),
	flush: vi.fn(async () => true),
}));
vi.mock("@/db", () => ({ dbPool: { end: vi.fn(async () => {}) } }));
vi.mock("@/lib/webhook-delivery", () => ({
	deliverDueWebhookAttempts: vi.fn(async () => ({ processed: 0, delivered: 0, retried: 0, deadLettered: 0 })),
}));

const REQUIRED_ENV = {
	NODE_ENV: "production",
	DATABASE_URL: "postgres://localhost/yello",
	BETTER_AUTH_SECRET: "test-secret",
	BETTER_AUTH_URL: "https://api.yello.test",
	S2_BASIN: "test-basin",
	S2_ACCESS_TOKEN: "test-token",
	CHAT_MESSAGE_SIGNING_PRIVATE_JWK: '{"kty":"OKP"}',
} as const;

function stubProductionWithoutEncryptionKey() {
	for (const [name, value] of Object.entries(REQUIRED_ENV)) {
		vi.stubEnv(name, value);
	}
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", "");
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe("webhook worker startup validation", () => {
	test.each([
		["long-lived worker", "@/workers/webhook-delivery"],
		["one-shot cron", "@/workers/webhook-delivery-once"],
	])("%s fails before processing without SECRETS_ENCRYPTION_KEY", async (_name, entrypoint) => {
		stubProductionWithoutEncryptionKey();

		await expect(import(entrypoint)).rejects.toThrow(
			"[env] Missing required environment variables: SECRETS_ENCRYPTION_KEY",
		);
		const { deliverDueWebhookAttempts } = await import("@/lib/webhook-delivery");
		expect(deliverDueWebhookAttempts).not.toHaveBeenCalled();
	});
});
