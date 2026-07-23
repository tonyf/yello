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

const intervalMs = positiveInt("EXTERNAL_SYNC_INTERVAL_MS", 5_000);
const batchOptions = {
	limit: positiveInt("EXTERNAL_SYNC_BATCH_SIZE", 50),
	concurrency: positiveInt("EXTERNAL_SYNC_CONCURRENCY", 4),
	leaseMs: positiveInt("EXTERNAL_SYNC_LEASE_MS", 60_000),
	maxAttempts: positiveInt("EXTERNAL_SYNC_MAX_ATTEMPTS", 8),
	baseRetryMs: positiveInt("EXTERNAL_SYNC_BASE_RETRY_MS", 1_000),
};
let stopping = false;
let wake: (() => void) | undefined;

for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.on(signal, () => {
		console.info("[external-sync-worker] shutdown requested", { signal });
		stopping = true;
		wake?.();
	});
}

console.info("[external-sync-worker] starting", { intervalMs, ...batchOptions });
while (!stopping) {
	try {
		const result = await reconcileExternalSyncJobs(batchOptions);
		if (result.claimed > 0) console.info("[external-sync-worker] batch complete", result);
	} catch (error) {
		console.error("[external-sync-worker] batch failed", {
			errorCode: error instanceof Error ? error.name : "NonError",
		});
		if (process.env.SENTRY_DSN) Sentry.captureException(error);
	}
	if (!stopping) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, intervalMs);
			wake = () => {
				clearTimeout(timer);
				resolve();
			};
		}).finally(() => {
			wake = undefined;
		});
	}
}

await dbPool.end();
console.info("[external-sync-worker] shutdown complete");
