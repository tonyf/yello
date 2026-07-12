/** Enqueue every current search and billing subject for desired-state reconciliation. */
import "dotenv/config";
import { dbPool } from "../src/db";

try {
	const result = await dbPool.query<{ enqueued: number }>(`
		WITH subjects AS (
			SELECT 'agent_search'::text AS kind, id AS subject_id FROM "user" WHERE role = 'agent'
			UNION
			SELECT 'agent_billing', id FROM "user" WHERE role IS DISTINCT FROM 'agent'
			UNION
			SELECT 'agent_billing', id FROM organization
		), enqueued AS (
			SELECT yello_enqueue_external_sync_job(kind, subject_id) FROM subjects
		)
		SELECT count(*)::int AS enqueued FROM enqueued
	`);
	console.info("[external-sync-backfill] reconciliation enqueued", { enqueued: result.rows[0]?.enqueued ?? 0 });
} catch (error) {
	console.error("[external-sync-backfill] failed", {
		errorCode: error instanceof Error ? error.name : "NonError",
	});
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
