import { logger, serializeError } from "@server/infra/logger";
import type { createHostedEvents } from "./hosted-events";

/** Explicit application wiring only. Durable SQL state owns retries and restart recovery. */
export function startHostedEventWorker(events: ReturnType<typeof createHostedEvents>) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		let phase = "prune";

		try {
			await events.prune();
			phase = "enqueue";
			await events.enqueue();
			phase = "deliver";

			for (let count = 0; count < 20 && !controller.signal.aborted; count++)
				if (!(await events.deliverOne(controller.signal))) break;
		} catch (error) {
			if (!controller.signal.aborted)
				logger.warn("Hosted event worker unavailable; durable attempts remain queued", {
					phase,
					...serializeError(error),
				});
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
