/** Enqueue an agent-billing reconciliation job for every user. */
import "dotenv/config";
import { dbPool } from "../src/db";

try {
	const result = await dbPool.query<{ enqueued: number }>(`
		WITH enqueued AS (
			INSERT INTO external_sync_job (id, kind, "subjectId")
			SELECT gen_random_uuid()::text, 'agent_billing', u.id
			FROM "user" u
			ON CONFLICT (kind, "subjectId") DO UPDATE SET
				version = external_sync_job.version + 1,
				status = 'pending',
				"availableAt" = now(),
				"updatedAt" = now(),
				"claimToken" = NULL,
				"claimedAt" = NULL,
				"claimExpiresAt" = NULL
			RETURNING 1
		)
		SELECT count(*)::int AS enqueued FROM enqueued
	`);
	console.info("[external-sync] reconciliation enqueued", { enqueued: result.rows[0]?.enqueued ?? 0 });
} catch (error) {
	console.error("[external-sync] enqueue failed", {
		errorCode: error instanceof Error ? error.name : "NonError",
	});
	process.exitCode = 1;
} finally {
	await dbPool.end();
}
