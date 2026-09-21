import { db } from "@server/db";
import { chatDeletion } from "@server/db/schema";
import { logger } from "@server/infra/logger";
import { deleteChatStreams } from "@server/infra/s2";
import { asc, eq, lte } from "drizzle-orm";

const POLL_INTERVAL_MS = 30_000;

const BATCH_SIZE = 25;

/** A database trigger records every chat deletion in the deleting transaction,
 * including foreign-key cascades. A failed external delete remains retryable.
 */
export async function processChatDeletions(signal?: AbortSignal): Promise<number> {
	let processed = 0;

	while (processed < BATCH_SIZE && !signal?.aborted) {
		const found = await db.transaction(async (tx) => {
			const [job] = await tx
				.select()
				.from(chatDeletion)
				.where(lte(chatDeletion.nextAttemptAt, new Date()))
				.orderBy(asc(chatDeletion.nextAttemptAt))
				.limit(1)
				.for("update", { skipLocked: true });

			if (!job) return false;

			try {
				await deleteChatStreams(job.chatId, undefined, signal);
				await tx.delete(chatDeletion).where(eq(chatDeletion.chatId, job.chatId));
			} catch (error) {
				if (signal?.aborted) throw error;
				const attempts = job.attempts + 1;
				const delay = Math.min(3_600_000, POLL_INTERVAL_MS * 2 ** Math.min(attempts - 1, 7));
				await tx
					.update(chatDeletion)
					.set({ attempts, nextAttemptAt: new Date(Date.now() + delay) })
					.where(eq(chatDeletion.chatId, job.chatId));
				logger.warn("Chat storage deletion will retry", { chatId: job.chatId, attempts });
			}

			return true;
		});

		if (!found) break;
		processed++;
	}

	return processed;
}

/** One loop per server; row locks allow replicas to share the queue safely. */
export function startChatDeletionWorker() {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			await processChatDeletions(controller.signal);
		} catch {
			if (!controller.signal.aborted) logger.warn("Chat deletion worker unavailable; retrying");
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
