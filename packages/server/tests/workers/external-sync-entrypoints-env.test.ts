import { afterEach, describe, expect, test, vi } from "vitest";

const reconcileSpy = vi.hoisted(() => vi.fn(async () => ({ claimed: 0 })));

// A machine running these tests may have a real packages/server/.env that
// dotenv loads inside the entrypoints; stub every env var validateEnv looks
// at so ambient values (e.g. SECRETS_ENCRYPTION_KEY) cannot change the
// outcome. CI has no .env, which is why this only ever failed locally.
const VALID_SECRETS_KEY = Buffer.alloc(32, 7).toString("base64url");

vi.mock("@sentry/bun", () => ({
	init: vi.fn(),
	captureException: vi.fn(),
	flush: vi.fn(async () => true),
}));
vi.mock("@server/db", () => ({ dbPool: { close: vi.fn(async () => {}) } }));
vi.mock("@server/infra/external-sync", () => ({ reconcileExternalSyncJobs: reconcileSpy }));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.resetModules();
});

describe("external-sync worker startup validation", () => {
	test.each([
		["long-lived worker", "@server/workers/external-sync"],
		["one-shot cron", "@server/workers/external-sync-once"],
	])("%s fails before claiming work without S2 configuration when NODE_ENV is unset", async (_name, entrypoint) => {
		vi.stubEnv("NODE_ENV", "");
		vi.stubEnv("DATABASE_URL", "postgres://localhost/yello");
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", VALID_SECRETS_KEY);
		vi.stubEnv("S2_BASIN", "");
		vi.stubEnv("S2_ACCESS_TOKEN", "");

		await expect(import(entrypoint)).rejects.toThrow(
			"[env] Missing required environment variables: S2_BASIN, S2_ACCESS_TOKEN",
		);
		expect(reconcileSpy).not.toHaveBeenCalled();
	});

	test("one-shot cron starts with the external-sync worker profile configured", async () => {
		vi.stubEnv("NODE_ENV", "");
		vi.stubEnv("DATABASE_URL", "postgres://localhost/yello");
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", VALID_SECRETS_KEY);
		vi.stubEnv("S2_BASIN", "test-basin");
		vi.stubEnv("S2_ACCESS_TOKEN", "test-token");

		await expect(import("@server/workers/external-sync-once")).resolves.toBeDefined();
		expect(reconcileSpy).toHaveBeenCalledOnce();
	});
});
