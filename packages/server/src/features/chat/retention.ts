import { type S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { chatRetention } from "@server/db/schema";
import { withDeadline } from "@server/infra/abort";
import { logger } from "@server/infra/logger";
import { getS2Basin, isMissingS2Stream } from "@server/infra/s2";
import { DirectionalLayout } from "@server/protocol/directional";
import { asc, eq, lte } from "drizzle-orm";
import { chatRetentionPolicy, type ChatRetentionPolicy } from "./retention-policy";

const POLL_INTERVAL_MS = 30_000;

const RECHECK_INTERVAL_MS = 5 * 60_000;

const BATCH_SIZE = 25;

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

/** Row locks serialize a chat's updates across replicas; failures retain their
 * queue position and never turn an unknown subscription into a free plan.
 */
export async function processChatRetentions(signal = new AbortController().signal): Promise<number> {
	let processed = 0;

	while (processed < BATCH_SIZE && !signal.aborted) {
		const found = await db.transaction(async (tx) => {
			const [job] = await tx
				.select()
				.from(chatRetention)
				.where(lte(chatRetention.nextCheckAt, new Date()))
				.orderBy(asc(chatRetention.nextCheckAt), asc(chatRetention.chatId))
				.limit(1)
				.for("update", { skipLocked: true });

			if (!job) return false;

			try {
				const chat = await tx.query.chat.findFirst({
					where: { id: { eq: job.chatId } },
					columns: { storage: true },
					with: {
						agentA: { columns: { userId: true, organizationId: true } },
						agentB: { columns: { userId: true, organizationId: true } },
					},
				});

				if (!chat) return false;
				await withDeadline(15_000, signal, async (deadline) => {
					const policy = await chatRetentionPolicy([chat.agentA, chat.agentB], deadline);
					await configureChatRetention(getS2Basin(), DirectionalLayout.parse(chat.storage), policy, deadline);
				});
				await tx
					.update(chatRetention)
					.set({ attempts: 0, nextCheckAt: new Date(Date.now() + RECHECK_INTERVAL_MS) })
					.where(eq(chatRetention.chatId, job.chatId));
			} catch (error) {
				if (signal.aborted) throw error;
				const attempts = job.attempts + 1;
				const delay = Math.min(RECHECK_INTERVAL_MS, POLL_INTERVAL_MS * 2 ** Math.min(attempts - 1, 4));
				await tx
					.update(chatRetention)
					.set({ attempts, nextCheckAt: new Date(Date.now() + delay) })
					.where(eq(chatRetention.chatId, job.chatId));
				logger.warn("Chat retention update will retry", { chatId: job.chatId, attempts, error: String(error) });
			}

			return true;
		});

		if (!found) break;
		processed++;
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
