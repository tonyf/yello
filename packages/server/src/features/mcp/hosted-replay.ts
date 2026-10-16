import { db } from "@server/db";
import { oauthClientAssertion, oauthDpopReplay } from "@server/db/schema";
import { logger, serializeError } from "@server/infra/logger";
import type { DpopReplayStore } from "better-auth/oauth2";
import { asc, inArray, lte } from "drizzle-orm";

const BATCH_SIZE = 500;

const SWEEP_INTERVAL_MS = 60_000;

/** Insert-only primary-key reservations hold across handlers, restarts, and replicas. */
export function createHostedDpopReplayStore(): DpopReplayStore {
	return {
		async reserve({ key, expiresAt }) {
			// Better Auth 1.7.1 accepts age equality against integer seconds.
			const invalidAt = (Math.floor(expiresAt.getTime() / 1_000) + 1) * 1_000;

			if (invalidAt <= Date.now()) return false;

			const created = await db
				.insert(oauthDpopReplay)
				.values({ id: key, expiresAt: new Date(invalidAt) })
				.onConflictDoNothing({ target: oauthDpopReplay.id })
				.returning({ id: oauthDpopReplay.id });

			// Verification may have started before expiry but awaited storage past it.
			// A sweep can now remove this row, so that delayed proof must fail closed.
			return created.length === 1 && invalidAt > Date.now();
		},
	};
}

/** Match the provider's integer-second boundary, including fractional assertion expiry. */
export async function pruneHostedReplayRecords(now = new Date()): Promise<number> {
	let removed = 0;

	for (const table of [oauthClientAssertion, oauthDpopReplay]) {
		const cutoff = new Date(Math.floor(now.getTime() / 1_000) * 1_000);

		removed += await db.transaction(async (tx) => {
			const due = await tx
				.select({ id: table.id })
				.from(table)
				.where(lte(table.expiresAt, cutoff))
				.orderBy(asc(table.expiresAt), asc(table.id))
				.limit(BATCH_SIZE)
				.for("update", { skipLocked: true });

			if (due.length === 0) return 0;

			await tx.delete(table).where(
				inArray(
					table.id,
					due.map((row) => row.id),
				),
			);

			return due.length;
		});
	}

	return removed;
}

/** The existing server worker lifecycle runs a bounded sweep immediately and once per minute. */
export function startHostedReplayCleanupWorker(prune = pruneHostedReplayRecords) {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			while (!stopped && (await prune()) >= BATCH_SIZE) {
				// Drain full batches before sleeping so sustained traffic cannot outgrow the sweep.
			}
		} catch (error) {
			logger.warn("Hosted OAuth replay cleanup failed; retrying", serializeError(error));
		} finally {
			if (!stopped)
				timer = setTimeout(() => {
					running = run();
				}, SWEEP_INTERVAL_MS);
		}
	}

	running = run();

	return async () => {
		stopped = true;
		clearTimeout(timer);
		await running;
	};
}
