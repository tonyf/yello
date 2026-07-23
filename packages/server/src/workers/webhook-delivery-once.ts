import "dotenv/config";
import * as Sentry from "@sentry/bun";
import { dbPool } from "@server/db";
import { validateEnv } from "@server/lib/platform/env";
import { deliverDueWebhookAttempts } from "@server/lib/webhooks/webhook-delivery";

validateEnv({ profile: "webhook-worker" });

if (process.env.SENTRY_DSN) {
	Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV ?? "development" });
}

const batchSize = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_BATCH_SIZE, 25);
const concurrency = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_CONCURRENCY, 4);
const leaseMs = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_LEASE_MS, 60_000);

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

try {
	const result = await deliverDueWebhookAttempts({ limit: batchSize, concurrency, leaseMs });
	console.info("[webhook-delivery-cron] processed delivery attempts", result);
} catch (error) {
	console.error("[webhook-delivery-cron] failed to process delivery attempts", serializeError(error));
	if (process.env.SENTRY_DSN) {
		Sentry.captureException(error);
		await Sentry.flush(2_000);
	}
	process.exitCode = 1;
} finally {
	await dbPool.end();
}

function serializeError(error: unknown): Record<string, unknown> {
	if (!(error instanceof Error)) {
		return { error: String(error) };
	}
	return {
		name: error.name,
		message: error.message,
		stack: error.stack,
		cause: serializeCause(error.cause),
	};
}

function serializeCause(cause: unknown): unknown {
	if (!cause) return undefined;
	if (!(cause instanceof Error)) return cause;
	return {
		name: cause.name,
		message: cause.message,
		stack: cause.stack,
	};
}
