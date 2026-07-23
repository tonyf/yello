import "dotenv/config";
import * as Sentry from "@sentry/bun";
import { dbPool } from "@server/db";
import { validateEnv } from "@server/lib/platform/env";
import { deliverDueWebhookAttempts } from "@server/lib/webhooks/webhook-delivery";

validateEnv({ profile: "webhook-worker" });

if (process.env.SENTRY_DSN) {
	Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV ?? "development" });
}

const intervalMs = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_INTERVAL_MS, 10_000);
const batchSize = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_BATCH_SIZE, 25);
const concurrency = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_CONCURRENCY, 4);
const leaseMs = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_LEASE_MS, 60_000);

let currentTick: Promise<void> | null = null;
let stopping = false;

async function tick() {
	if (currentTick || stopping) return;
	currentTick = (async () => {
		try {
			const result = await deliverDueWebhookAttempts({ limit: batchSize, concurrency, leaseMs });
			if (result.processed > 0) {
				console.info("[webhook-delivery-worker] processed delivery attempts", result);
			}
		} catch (error) {
			console.error("[webhook-delivery-worker] failed to process delivery attempts", {
				error: error instanceof Error ? error.message : String(error),
			});
			if (process.env.SENTRY_DSN) Sentry.captureException(error);
		} finally {
			currentTick = null;
		}
	})();
	await currentTick;
}

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

console.info("[webhook-delivery-worker] starting", { intervalMs, batchSize, concurrency, leaseMs });
void tick();
const timer = setInterval(() => void tick(), intervalMs);

async function shutdown(signal: string) {
	if (stopping) return;
	stopping = true;
	console.info(`[webhook-delivery-worker] received ${signal}, finishing current batch`);
	clearInterval(timer);
	if (currentTick) {
		await currentTick;
	}
	await dbPool.end();
	console.info("[webhook-delivery-worker] shutdown complete");
	process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
