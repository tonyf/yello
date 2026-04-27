import { backfillPublicAgentsToTurbopuffer } from "@/lib/agent-search";

const log = {
	info: (msg: string, data?: Record<string, unknown>) =>
		console.log(`[cron-agent-search] ${msg}`, data ? JSON.stringify(data) : ""),
	warn: (msg: string, data?: Record<string, unknown>) =>
		console.warn(`[cron-agent-search] ${msg}`, data ? JSON.stringify(data) : ""),
	error: (msg: string, data?: Record<string, unknown>) =>
		console.error(`[cron-agent-search] ${msg}`, data ? JSON.stringify(data) : ""),
};

let isRunning = false;

type BunCronGlobal = {
	cron?: (schedule: string, task: () => void | Promise<void>) => unknown;
};

export async function backfillPublicAgentSearchIndex() {
	if (isRunning) {
		log.info("Skipping backfill run, previous run is still active");
		return;
	}

	isRunning = true;
	try {
		const result = await backfillPublicAgentsToTurbopuffer({
			batchSize: process.env.AGENT_SEARCH_BACKFILL_BATCH_SIZE,
		});

		if (result.skipped) {
			log.warn("Skipped public agent search backfill", {
				reason: result.reason,
				namespace: result.namespace,
			});
			return;
		}

		log.info("Public agent search backfill completed", {
			namespace: result.namespace,
			runId: result.runId,
			scanned: result.scanned,
			indexed: result.indexed,
			staleDeleted: result.staleDeleted,
		});
	} catch (err) {
		log.error("Public agent search backfill failed", {
			error: err instanceof Error ? err.message : String(err),
		});
	} finally {
		isRunning = false;
	}
}

function scheduleCron(name: string, schedule: string, task: () => void | Promise<void>) {
	const bun = (globalThis as typeof globalThis & { Bun?: BunCronGlobal }).Bun;
	if (!bun?.cron) {
		log.warn("Bun.cron is unavailable; cron job was not scheduled", { name, schedule });
		return null;
	}

	return bun.cron(schedule, task);
}

const schedule = process.env.AGENT_SEARCH_BACKFILL_CRON ?? "0 3 * * *";

export default {
	backfillPublicAgentSearchIndex: scheduleCron(
		"backfillPublicAgentSearchIndex",
		schedule,
		backfillPublicAgentSearchIndex,
	),
};
