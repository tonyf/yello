import "dotenv/config";
import * as Sentry from "@sentry/bun";
import { dbPool } from "@/db";
import { logger, serializeError } from "@/lib/logger";
import { deliverDueWebhookAttempts } from "@/lib/webhook-delivery";

if (process.env.SENTRY_DSN) {
	Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV ?? "development" });
}

const batchSize = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_BATCH_SIZE, 25);

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

try {
	const result = await deliverDueWebhookAttempts({ limit: batchSize });
	console.info("[webhook-delivery-cron] processed delivery attempts", result);
} catch (error) {
	logger.error("[webhook-delivery-cron] failed to process delivery attempts", serializeError(error));
	if (process.env.SENTRY_DSN) {
		Sentry.captureException(error);
		await Sentry.flush(2_000);
	}
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
