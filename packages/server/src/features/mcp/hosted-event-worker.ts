import { logger } from "@server/infra/logger";
import type { createHostedEvents } from "./hosted-events";

/** Explicit application wiring only. Durable SQL state owns retries and restart recovery. */
export function startHostedEventWorker(events: ReturnType<typeof createHostedEvents>) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			await events.prune();
			await events.enqueue();

			for (let count = 0; count < 20 && !controller.signal.aborted; count++)
				if (!(await events.deliverOne(controller.signal))) break;
		} catch {
			if (!controller.signal.aborted) logger.warn("Hosted event worker unavailable; durable attempts remain queued");
		} finally {
			if (!controller.signal.aborted)
				timer = setTimeout(() => {
					running = run();
				}, 1000);
		}
	}

	running = run();

	return async () => {
		controller.abort();
		clearTimeout(timer);
		await running;
	};
}
