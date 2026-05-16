import "dotenv/config";
import { deliverDueWebhookAttempts } from "@/lib/webhook-delivery";

const batchSize = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_BATCH_SIZE, 25);

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

try {
	const result = await deliverDueWebhookAttempts({ limit: batchSize });
	console.info("[webhook-delivery-cron] processed delivery attempts", result);
	process.exit(0);
} catch (error) {
	console.error("[webhook-delivery-cron] failed to process delivery attempts", {
		error: error instanceof Error ? error.message : String(error),
	});
	process.exit(1);
}
