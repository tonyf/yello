import "dotenv/config";
import * as Sentry from "@sentry/bun";
import { dbPool } from "@server/db";
import { reconcileExternalSyncJobs } from "@server/lib/external-sync";
import { validateEnv } from "@server/lib/platform/env";

validateEnv({ profile: "external-sync-worker", requireAll: true });

if (process.env.SENTRY_DSN) {
	Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV ?? "development" });
}

function positiveInt(name: string, fallback: number) {
	const value = Number.parseInt(process.env[name] ?? "", 10);
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

try {
	const result = await reconcileExternalSyncJobs({
		limit: positiveInt("EXTERNAL_SYNC_BATCH_SIZE", 50),
		concurrency: positiveInt("EXTERNAL_SYNC_CONCURRENCY", 4),
		leaseMs: positiveInt("EXTERNAL_SYNC_LEASE_MS", 60_000),
		maxAttempts: positiveInt("EXTERNAL_SYNC_MAX_ATTEMPTS", 8),
		baseRetryMs: positiveInt("EXTERNAL_SYNC_BASE_RETRY_MS", 1_000),
	});
	console.info("[external-sync-cron] batch complete", result);
} catch (error) {
	console.error("[external-sync-cron] batch failed", {
		errorCode: error instanceof Error ? error.name : "NonError",
	});
	if (process.env.SENTRY_DSN) {
		Sentry.captureException(error);
		await Sentry.flush(2_000);
	}
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
