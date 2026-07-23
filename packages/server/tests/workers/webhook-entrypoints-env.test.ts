import { afterEach, describe, expect, test, vi } from "vitest";

const validateEnvSpy = vi.hoisted(() => vi.fn());

vi.mock("@server/infra/env", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@server/infra/env")>();
	return {
		...actual,
		validateEnv: (...args: Parameters<typeof actual.validateEnv>) => {
			validateEnvSpy(...args);
			return actual.validateEnv(...args);
		},
	};
});

vi.mock("@sentry/bun", () => ({
	init: vi.fn(),
	captureException: vi.fn(),
	flush: vi.fn(async () => true),
}));
vi.mock("@server/db", () => ({ dbPool: { end: vi.fn(async () => {}) } }));
vi.mock("@server/features/webhooks/webhook-delivery", () => ({
	deliverDueWebhookAttempts: vi.fn(async () => ({ processed: 0, delivered: 0, retried: 0, deadLettered: 0 })),
}));

const REQUIRED_ENV = {
	NODE_ENV: "production",
	DATABASE_URL: "postgres://localhost/yello",
} as const;

const SERVER_ONLY_REQUIRED_ENV = [
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
	"S2_BASIN",
	"S2_ACCESS_TOKEN",
	"CHAT_MESSAGE_SIGNING_PRIVATE_JWK",
] as const;

function stubServerOnlyRequiredEnvAsMissing() {
	for (const name of SERVER_ONLY_REQUIRED_ENV) {
		vi.stubEnv(name, "");
	}
}

function stubProductionWithoutEncryptionKey() {
	for (const [name, value] of Object.entries(REQUIRED_ENV)) {
		vi.stubEnv(name, value);
	}
	vi.stubEnv("SECRETS_ENCRYPTION_KEY", "");
	stubServerOnlyRequiredEnvAsMissing();
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.resetModules();
});

describe("webhook worker startup validation", () => {
	test.each([
		["long-lived worker", "@server/workers/webhook-delivery"],
		["one-shot cron", "@server/workers/webhook-delivery-once"],
	])("%s fails before processing without SECRETS_ENCRYPTION_KEY", async (_name, entrypoint) => {
		stubProductionWithoutEncryptionKey();

		await expect(import(entrypoint)).rejects.toThrow(
			"[env] Missing required environment variables: SECRETS_ENCRYPTION_KEY",
		);
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		expect(deliverDueWebhookAttempts).not.toHaveBeenCalled();
		expect(validateEnvSpy).toHaveBeenCalledWith({ profile: "webhook-worker" });
	});

	test("one-shot cron starts with only the worker profile variables", async () => {
		for (const [name, value] of Object.entries(REQUIRED_ENV)) {
			vi.stubEnv(name, value);
		}
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64url"));
		stubServerOnlyRequiredEnvAsMissing();

		await expect(import("@server/workers/webhook-delivery-once")).resolves.toBeDefined();

		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		expect(deliverDueWebhookAttempts).toHaveBeenCalledOnce();
		expect(validateEnvSpy).toHaveBeenCalledWith({ profile: "webhook-worker" });
	});
});
