import { randomUUID } from "node:crypto";
import { type S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { chatRetention } from "@server/db/schema";
import { withDeadline } from "@server/infra/abort";
import { logger, serializeError } from "@server/infra/logger";
import { getS2Basin, isMissingS2Stream } from "@server/infra/s2";
import { DirectionalLayout } from "@server/protocol/directional";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { chatRetentionPolicy, type ChatRetentionPolicy } from "./retention-policy";

const POLL_INTERVAL_MS = 30_000;

const RECHECK_INTERVAL_MS = 5 * 60_000;

const BATCH_SIZE = 25;

const RECONFIGURE_DEADLINE_MS = 15_000;

// Outlasts the reconfiguration deadline so a slow job is not claimed twice.
const LEASE_MS = 60_000;

/** Existing streams keep their creation-time config until explicitly updated.
 * Never recreate a missing stream: it would invalidate sequence identities.
 */
export async function configureChatRetention(
	basin: S2Basin,
	layout: DirectionalLayout,
	retentionPolicy: ChatRetentionPolicy,
	signal: AbortSignal,
) {
	const results = await Promise.allSettled(
		layout.directions.map(async ({ streamId }) => {
			try {
				const config = await basin.streams.getConfig({ stream: streamId }, { signal });
				const current = config.retentionPolicy;

				const matches =
					"infinite" in retentionPolicy
						? !!current && "infinite" in current
						: !!current && "ageSecs" in current && current.ageSecs === retentionPolicy.ageSecs;

				if (!matches) await basin.streams.reconfigure({ stream: streamId, retentionPolicy }, { signal });
			} catch (error) {
				if (!isMissingS2Stream(error)) throw error;
			}
		}),
	);

	const failed = results.find((result) => result.status === "rejected");

	if (failed) throw failed.reason;
}

/** One statement claims each job with a fresh lease token, so billing and storage calls never
 * hold a connection or row lock. Another replica skips the job until the lease expires.
 * Completion applies only while the token is current; a trigger re-enqueue clears it and wins.
 * Failures back off and never turn an unknown subscription into a free plan.
 */
export async function processChatRetentions(signal = new AbortController().signal): Promise<number> {
	let processed = 0;

	while (processed < BATCH_SIZE && !signal.aborted) {
		const leaseToken = randomUUID();

		const due = db
			.select({ chatId: chatRetention.chatId })
			.from(chatRetention)
			.where(lte(chatRetention.nextCheckAt, new Date()))
			.orderBy(asc(chatRetention.nextCheckAt), asc(chatRetention.chatId))
			.limit(1)
			.for("update", { skipLocked: true });

		const [job] = await db
			.update(chatRetention)
			.set({ leaseToken, nextCheckAt: new Date(Date.now() + LEASE_MS) })
			// A scalar subquery runs once; IN lets the planner re-run it per row and claim many jobs.
			.where(eq(chatRetention.chatId, sql`(${due})`))
			.returning();

		if (!job) break;
		processed++;
		const leased = and(eq(chatRetention.chatId, job.chatId), eq(chatRetention.leaseToken, leaseToken));

		try {
			const chat = await db.query.chat.findFirst({
				where: { id: { eq: job.chatId } },
				columns: { storage: true },
				with: {
					agentA: { columns: { userId: true, organizationId: true } },
					agentB: { columns: { userId: true, organizationId: true } },
				},
			});

			// A deleted chat cascades its job.
			if (!chat) continue;
			await withDeadline(RECONFIGURE_DEADLINE_MS, signal, async (deadline) => {
				const policy = await chatRetentionPolicy([chat.agentA, chat.agentB], deadline);
				await configureChatRetention(getS2Basin(), DirectionalLayout.parse(chat.storage), policy, deadline);
			});
			await db
				.update(chatRetention)
				.set({ attempts: 0, leaseToken: null, nextCheckAt: new Date(Date.now() + RECHECK_INTERVAL_MS) })
				.where(leased);
		} catch (error) {
			// An aborted worker leaves the lease to expire.
			if (signal.aborted) throw error;
			const attempts = job.attempts + 1;
			const delay = Math.min(RECHECK_INTERVAL_MS, POLL_INTERVAL_MS * 2 ** Math.min(attempts - 1, 4));
			await db
				.update(chatRetention)
				.set({ attempts, leaseToken: null, nextCheckAt: new Date(Date.now() + delay) })
				.where(leased);
			logger.warn("Chat retention update will retry", { chatId: job.chatId, attempts, ...serializeError(error) });
		}
	}

	return processed;
}

export function startChatRetentionWorker() {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void>;

	async function run() {
		try {
			while (!controller.signal.aborted && (await processChatRetentions(controller.signal)) === BATCH_SIZE) {
				// Drain due batches before sleeping so backlog does not add a delay per 25 chats.
			}
		} catch {
			if (!controller.signal.aborted) logger.warn("Chat retention worker unavailable; retrying");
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
