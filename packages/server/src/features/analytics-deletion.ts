import { db } from "@server/db";
import { analyticsDeletion } from "@server/db/schema";
import { logger } from "@server/infra/logger";
import { deleteProductAnalytics } from "@server/infra/posthog";
import { and, asc, eq, lte } from "drizzle-orm";

const POLL_INTERVAL_MS = 30_000;

const BATCH_SIZE = 25;

// An operational retry limit, not a claim about PostHog's ingestion latency.
const NO_MATCH_REVIEW_ATTEMPTS = 5;

/** A database trigger records withdrawals and account deletions in the deleting transaction,
 * including foreign-key cascades. A failed external delete remains retryable.
 */
export async function processAnalyticsDeletions(signal?: AbortSignal): Promise<number> {
	let processed = 0;

	while (processed < BATCH_SIZE && !signal?.aborted) {
		const found = await db.transaction(async (tx) => {
			const [job] = await tx
				.select()
				.from(analyticsDeletion)
				.where(and(eq(analyticsDeletion.status, "pending"), lte(analyticsDeletion.nextAttemptAt, new Date())))
				.orderBy(asc(analyticsDeletion.nextAttemptAt))
				.limit(1)
				.for("update", { skipLocked: true });

			if (!job) return false;

			const attempts = job.attempts + 1;
			let status: "pending" | "needs_review" = "pending";

			try {
				const result = await deleteProductAnalytics(job.distinctId, signal);

				if (result === "accepted") {
					// Provider acceptance is not verified erasure. Retain the identity
					// for reconciliation, including late SDK batches from other replicas.
					await tx
						.update(analyticsDeletion)
						.set({ status: "accepted", attempts })
						.where(eq(analyticsDeletion.distinctId, job.distinctId));

					return true;
				}

				if (attempts >= NO_MATCH_REVIEW_ATTEMPTS) {
					status = "needs_review";
					logger.error("Analytics deletion requires review: no matching PostHog person", {
						distinctId: job.distinctId,
						attempts,
					});
				}
			} catch (error) {
				if (signal?.aborted) throw error;
				logger.warn("Analytics deletion will retry", { distinctId: job.distinctId, attempts });
			}

			const delay = Math.min(3_600_000, POLL_INTERVAL_MS * 2 ** Math.min(attempts - 1, 7));
			await tx
				.update(analyticsDeletion)
				.set({ attempts, status, nextAttemptAt: new Date(Date.now() + delay) })
				.where(eq(analyticsDeletion.distinctId, job.distinctId));

			return true;
		});

		if (!found) break;
		processed++;
	}

	return processed;
}

/** One loop per server; row locks allow replicas to share the queue safely. */
export function startAnalyticsDeletionWorker() {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			await processAnalyticsDeletions(controller.signal);
		} catch {
			if (!controller.signal.aborted) logger.warn("Analytics deletion worker unavailable; retrying");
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
