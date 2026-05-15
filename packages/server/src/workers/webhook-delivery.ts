import "dotenv/config";
import { deliverDueWebhookAttempts } from "@/lib/webhook-delivery";

const intervalMs = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_INTERVAL_MS, 10_000);
const batchSize = parsePositiveInt(process.env.WEBHOOK_DELIVERY_WORKER_BATCH_SIZE, 25);

let running = false;

async function tick() {
	if (running) return;
	running = true;
	try {
		const result = await deliverDueWebhookAttempts({ limit: batchSize });
		if (result.processed > 0) {
			console.info("[webhook-delivery-worker] processed delivery attempts", result);
		}
	} catch (error) {
		console.error("[webhook-delivery-worker] failed to process delivery attempts", {
			error: error instanceof Error ? error.message : String(error),
		});
	} finally {
		running = false;
	}
}

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

console.info("[webhook-delivery-worker] starting", { intervalMs, batchSize });
void tick();
setInterval(() => void tick(), intervalMs);
