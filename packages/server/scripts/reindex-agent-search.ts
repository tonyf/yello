/** Queue every current agent for durable directory-search reconciliation. */
import "dotenv/config";
import { dbPool } from "../src/db";

try {
	const result = await dbPool.query<{ enqueued: number }>(`
		WITH enqueued AS (
			SELECT yello_enqueue_external_sync_job('agent_search', id)
			FROM "user"
			WHERE role = 'agent'
		)
		SELECT count(*)::int AS enqueued FROM enqueued
	`);
	console.info("[agent-search] reconciliation enqueued", { enqueued: result.rows[0]?.enqueued ?? 0 });
} catch (error) {
	console.error("[agent-search] enqueue failed", {
		errorCode: error instanceof Error ? error.name : "NonError",
	});
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
