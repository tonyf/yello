import { db } from "@server/db";
import { eventPublication } from "@server/db/schema";
import { logger } from "@server/infra/logger";
import { asc, inArray, lte } from "drizzle-orm";

const BATCH_SIZE = 100;

const POLL_INTERVAL_MS = 60_000;

/** A fixed publication window bounds raw payload and deduplication storage. Delivery rows cascade with it. */
export async function pruneEventPublications() {
	return db.transaction(async (tx) => {
		const due = await tx
			.select({ id: eventPublication.id })
			.from(eventPublication)
			.where(lte(eventPublication.expiresAt, new Date()))
			.orderBy(asc(eventPublication.expiresAt), asc(eventPublication.id))
			.limit(BATCH_SIZE)
			.for("update", { skipLocked: true });

		if (!due.length) return 0;
		await tx.delete(eventPublication).where(
			inArray(
				eventPublication.id,
				due.map((row) => row.id),
			),
		);

		return due.length;
	});
}

export function startEventRetentionWorker() {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			while (!stopped && (await pruneEventPublications()) === BATCH_SIZE) {
				/* Drain bounded batches. */
			}
		} catch {
			if (!stopped) logger.warn("Event retention worker unavailable; retrying");
		} finally {
			if (!stopped)
				timer = setTimeout(() => {
					running = run();
				}, POLL_INTERVAL_MS);
		}
	}

	running = run();

	return async () => {
		stopped = true;
		clearTimeout(timer);
		await running;
	};
}
