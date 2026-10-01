import { db, type DbTransaction } from "@server/db";
import { agentEventInbox, eventInboxStream } from "@server/db/schema";
import { logger } from "@server/infra/logger";
import { deleteS2Stream } from "@server/infra/s2";
import { inboxStream } from "@server/protocol/events";
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { EventError } from "./errors";

const POLL_INTERVAL_MS = 30_000;

const ACTIVE_RECHECK_MS = 3_600_000;

const BATCH_SIZE = 25;

export type PreparedInboxStream = { agentId: string; generation: string; attempted: boolean };

/** Prepare outside the creator transaction, avoiding a nested connection while it holds row locks. */
export async function withPreparedInboxStreams<T>(
	agentId: string,
	count: number,
	operation: (prepared: PreparedInboxStream[]) => Promise<T>,
): Promise<T> {
	const prepared = Array.from({ length: count }, () => ({
		agentId,
		generation: crypto.randomUUID(),
		attempted: false,
	}));

	await db.insert(eventInboxStream).values(
		prepared.map(({ agentId, generation }) => ({
			agentId,
			generation,
			nextAttemptAt: new Date(Date.now() + POLL_INTERVAL_MS),
		})),
	);

	try {
		return await operation([...prepared]);
	} finally {
		const unused = prepared.filter((stream) => !stream.attempted).map((stream) => stream.generation);

		if (unused.length)
			await db
				.delete(eventInboxStream)
				.where(inArray(eventInboxStream.generation, unused))
				.catch(() => logger.warn("Unused inbox generation cleanup will retry", { agentId }));
	}
}

/** The cleanup worker cannot inspect an in-flight creator; a worker that won first prevents creation. */
export async function lockPreparedInboxStream(tx: DbTransaction, prepared: PreparedInboxStream) {
	const [intent] = await tx
		.select()
		.from(eventInboxStream)
		.where(and(eq(eventInboxStream.generation, prepared.generation), eq(eventInboxStream.agentId, prepared.agentId)))
		.for("update");

	if (!intent) throw new EventError("inbox_provision_unavailable", 503);
}

/** Committed generation references preserve live streams; obsolete/uncommitted generations are retryably deleted. */
export async function processInboxStreamCleanups(signal?: AbortSignal): Promise<number> {
	let processed = 0;

	while (processed < BATCH_SIZE && !signal?.aborted) {
		const found = await db.transaction(async (tx) => {
			const [job] = await tx
				.select()
				.from(eventInboxStream)
				.where(lte(eventInboxStream.nextAttemptAt, new Date()))
				.orderBy(asc(eventInboxStream.nextAttemptAt))
				.limit(1)
				.for("update", { skipLocked: true });

			if (!job) return false;

			// Do not lock the inbox after its intent: creators lock inbox/profile before intent.
			// A plain committed read is sufficient because retired generation IDs are never reused.
			const [inbox] = await tx
				.select({ generation: agentEventInbox.generation })
				.from(agentEventInbox)
				.where(eq(agentEventInbox.agentId, job.agentId));

			if (inbox?.generation === job.generation) {
				await tx
					.update(eventInboxStream)
					.set({ attempts: 0, nextAttemptAt: new Date(Date.now() + ACTIVE_RECHECK_MS) })
					.where(eq(eventInboxStream.generation, job.generation));

				return true;
			}

			try {
				await deleteS2Stream(inboxStream(job.agentId, job.generation), undefined, signal);
				await tx.delete(eventInboxStream).where(eq(eventInboxStream.generation, job.generation));
			} catch (error) {
				if (signal?.aborted) throw error;
				const attempts = job.attempts + 1;
				const delay = Math.min(ACTIVE_RECHECK_MS, POLL_INTERVAL_MS * 2 ** Math.min(attempts - 1, 7));
				await tx
					.update(eventInboxStream)
					.set({ attempts, nextAttemptAt: new Date(Date.now() + delay) })
					.where(eq(eventInboxStream.generation, job.generation));
				logger.warn("Abandoned inbox stream cleanup will retry", {
					agentId: job.agentId,
					generation: job.generation,
					attempts,
				});
			}

			return true;
		});

		if (!found) break;
		processed++;
	}

	return processed;
}
