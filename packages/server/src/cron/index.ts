import agentSearchBackfill from "./agent-search-backfill";

const cron = {
	agentSearchBackfill,
};

console.log("[cron] Cron jobs registered");

export default cron;
export type CronType = typeof cron;
