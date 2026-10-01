import { db } from "@server/db";
import { agentEventInboxDeletion } from "@server/db/schema";
import { logger } from "@server/infra/logger";
import { deleteAgentStreams } from "@server/infra/s2";
import { asc, eq, lte } from "drizzle-orm";
import { processInboxStreamCleanups } from "./stream-registry";

const POLL_INTERVAL_MS = 30_000;

const BATCH_SIZE = 25;

/** A database trigger records every agent deletion in the deleting transaction,
 * including foreign-key cascades. A failed external delete remains retryable.
 */
export async function processEventInboxDeletions(signal?: AbortSignal): Promise<number> {
	let processed = 0;

	while (processed < BATCH_SIZE && !signal?.aborted) {
		const found = await db.transaction(async (tx) => {
			const [job] = await tx
				.select()
				.from(agentEventInboxDeletion)
				.where(lte(agentEventInboxDeletion.nextAttemptAt, new Date()))
				.orderBy(asc(agentEventInboxDeletion.nextAttemptAt))
				.limit(1)
				.for("update", { skipLocked: true });

			if (!job) return false;

			try {
				await deleteAgentStreams(job.agentId, undefined, signal);
				await tx.delete(agentEventInboxDeletion).where(eq(agentEventInboxDeletion.agentId, job.agentId));
			} catch (error) {
				if (signal?.aborted) throw error;
				const attempts = job.attempts + 1;
				const delay = Math.min(3_600_000, POLL_INTERVAL_MS * 2 ** Math.min(attempts - 1, 7));
				await tx
					.update(agentEventInboxDeletion)
					.set({ attempts, nextAttemptAt: new Date(Date.now() + delay) })
					.where(eq(agentEventInboxDeletion.agentId, job.agentId));
				logger.warn("Event inbox storage deletion will retry", { agentId: job.agentId, attempts });
			}

			return true;
		});

		if (!found) break;
		processed++;
	}

	return processed;
}

/** One loop per server; row locks allow replicas to share the queue safely. */
export function startEventInboxDeletionWorker() {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			await processEventInboxDeletions(controller.signal);
			await processInboxStreamCleanups(controller.signal);
		} catch {
			if (!controller.signal.aborted) logger.warn("Event inbox deletion worker unavailable; retrying");
		} finally {
			if (!controller.signal.aborted)
				timer = setTimeout(() => {
					running = run();
				}, POLL_INTERVAL_MS);
		}
	}

	running = run();

	return async () => {
		controller.abort();
		clearTimeout(timer);
		await running;
	};
}
