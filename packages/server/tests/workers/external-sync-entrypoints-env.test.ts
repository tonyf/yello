import { afterEach, describe, expect, test, vi } from "vitest";

const reconcileSpy = vi.hoisted(() => vi.fn(async () => ({ claimed: 0 })));

vi.mock("@sentry/bun", () => ({
	init: vi.fn(),
	captureException: vi.fn(),
	flush: vi.fn(async () => true),
}));
vi.mock("@/db", () => ({ dbPool: { end: vi.fn(async () => {}) } }));
vi.mock("@/lib/external-sync", () => ({ reconcileExternalSyncJobs: reconcileSpy }));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.resetModules();
});

describe("external-sync worker startup validation", () => {
	test.each([
		["long-lived worker", "@/workers/external-sync"],
		["one-shot cron", "@/workers/external-sync-once"],
	])("%s fails before claiming work without S2 configuration when NODE_ENV is unset", async (_name, entrypoint) => {
		vi.stubEnv("NODE_ENV", "");
		vi.stubEnv("DATABASE_URL", "postgres://localhost/yello");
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
		vi.stubEnv("S2_BASIN", "test-basin");
		vi.stubEnv("S2_ACCESS_TOKEN", "test-token");

		await expect(import("@/workers/external-sync-once")).resolves.toBeDefined();
		expect(reconcileSpy).toHaveBeenCalledOnce();
	});
});
