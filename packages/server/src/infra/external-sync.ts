import { db, dbPool } from "@server/db";
import * as schema from "@server/db/schema";
import { getAgentBillingUsage, trackAgentBillingDifference } from "@server/features/billing";
import { logger } from "@server/infra/logger";
import { chatStreamName, deleteStream } from "@server/infra/s2";
import { and, count, eq } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

export type ExternalSyncJobKind = "agent_billing" | "s2_chat_stream_delete";

export type ClaimedExternalSyncJob = {
	id: string;
	/** Read from the database, so legacy or unknown kinds can appear here. */
	kind: string;
	subjectId: string;
	version: number;
	attemptCount: number;
	claimToken: string;
};

type Queryable = Pick<PoolClient, "query">;
type Connectable = Pick<Pool, "connect" | "query">;

export type ExternalSyncAdapters = {
	billing: {
		getObservedAgentCount(subjectId: string): Promise<number>;
		applyAgentCountDifference(
			subjectId: string,
			difference: number,
			options: { headers: { "Idempotency-Key": string } },
		): Promise<void>;
	};
	s2: {
		deleteChatStream(chatId: string): Promise<void>;
	};
};

export type ExternalSyncDesiredState = {
	countOwnedAgents(subjectId: string): Promise<number>;
};

const defaultAdapters: ExternalSyncAdapters = {
	billing: {
		getObservedAgentCount: getAgentBillingUsage,
		applyAgentCountDifference: trackAgentBillingDifference,
	},
	s2: {
		async deleteChatStream(chatId) {
			await deleteStream(chatStreamName(chatId));
		},
	},
};

const defaultDesiredState: ExternalSyncDesiredState = {
	async countOwnedAgents(subjectId) {
		const [row] = await db
			.select({ value: count() })
			.from(schema.agent)
			.where(and(eq(schema.agent.userId, subjectId), eq(schema.agent.kind, "persistent")));
		return Number(row?.value ?? 0);
	},
};

export function externalSyncIdempotencyKey(job: ClaimedExternalSyncJob, observed: number, desired: number): string {
	return `external-sync:${job.id}:v${job.version}:o${observed}:d${desired}`;
}

export async function claimExternalSyncJobs(
	options: { limit: number; leaseMs: number },
	pool: Connectable = dbPool,
): Promise<ClaimedExternalSyncJob[]> {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const result = await client.query<{
			id: string;
			kind: string;
			subjectId: string;
			version: number;
			attemptCount: number;
			claimToken: string;
		}>(
			`WITH claimable AS (
				SELECT id
				FROM external_sync_job
				WHERE (status IN ('pending', 'dead') AND "availableAt" <= now())
					OR (status = 'processing' AND "claimExpiresAt" <= now())
				ORDER BY "availableAt", "createdAt", id
				FOR UPDATE SKIP LOCKED
				LIMIT $1
			)
			UPDATE external_sync_job AS job
			SET status = 'processing',
				"attemptCount" = job."attemptCount" + 1,
				"claimToken" = md5(random()::text || clock_timestamp()::text || job.id),
				"claimedAt" = now(),
				"claimExpiresAt" = now() + ($2 * interval '1 millisecond'),
				"updatedAt" = now()
			FROM claimable
			WHERE job.id = claimable.id
			RETURNING job.id, job.kind, job."subjectId", job.version,
				job."attemptCount", job."claimToken"`,
			[Math.max(1, Math.floor(options.limit)), Math.max(1, Math.floor(options.leaseMs))],
		);
		await client.query("COMMIT");
		return result.rows;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}

export async function processExternalSyncJob(
	job: ClaimedExternalSyncJob,
	options: {
		client?: Queryable;
		adapters?: ExternalSyncAdapters;
		desiredState?: ExternalSyncDesiredState;
		maxAttempts?: number;
		baseRetryMs?: number;
	} = {},
): Promise<"succeeded" | "retried" | "dead" | "superseded"> {
	const client = options.client ?? dbPool;
	const adapters = options.adapters ?? defaultAdapters;
	const desiredState = options.desiredState ?? defaultDesiredState;
	const maxAttempts = options.maxAttempts ?? 8;

	// A kind this worker does not understand (legacy rows, forward-compat) is
	// dead-lettered without executing anything: falling through to a default
	// handler would run the wrong side effect. The long availableAt keeps the
	// dead-job revisit loop from spinning on it while staying visible in logs.
	if (job.kind !== "agent_billing" && job.kind !== "s2_chat_stream_delete") {
		const result = await client.query(
			`UPDATE external_sync_job
			SET status = 'dead', "claimToken" = NULL, "claimedAt" = NULL, "claimExpiresAt" = NULL,
				"availableAt" = now() + interval '7 days', "lastError" = $4, "updatedAt" = now()
			WHERE id = $1 AND version = $2 AND status = 'processing' AND "claimToken" = $3`,
			[job.id, job.version, job.claimToken, `UnknownJobKind:${job.kind}`.slice(0, 120)],
		);
		if ((result.rowCount ?? 0) === 0) return "superseded";
		logger.warn("external sync job has an unknown kind; dead-lettered", jobMetadata(job));
		return "dead";
	}

	try {
		if (job.kind === "agent_billing") {
			const desired = await desiredState.countOwnedAgents(job.subjectId);
			const observed = await adapters.billing.getObservedAgentCount(job.subjectId);
			const difference = desired - observed;
			if (difference !== 0) {
				await adapters.billing.applyAgentCountDifference(job.subjectId, difference, {
					headers: { "Idempotency-Key": externalSyncIdempotencyKey(job, observed, desired) },
				});
			}
		} else {
			await adapters.s2.deleteChatStream(job.subjectId);
		}

		const result = await client.query(
			`UPDATE external_sync_job
			SET status = 'succeeded', "claimToken" = NULL, "claimedAt" = NULL,
				"claimExpiresAt" = NULL, "lastError" = NULL, "completedAt" = now(), "updatedAt" = now()
			WHERE id = $1 AND version = $2 AND status = 'processing' AND "claimToken" = $3`,
			[job.id, job.version, job.claimToken],
		);
		if ((result.rowCount ?? 0) === 0) return "superseded";
		logger.info("external sync job succeeded", jobMetadata(job));
		return "succeeded";
	} catch (error) {
		const dead = job.attemptCount >= maxAttempts;
		const retryMs = Math.min((options.baseRetryMs ?? 1_000) * 2 ** Math.max(0, job.attemptCount - 1), 60 * 60_000);
		const result = await client.query(
			`UPDATE external_sync_job
			SET status = $4, "claimToken" = NULL, "claimedAt" = NULL, "claimExpiresAt" = NULL,
				"availableAt" = now() + ($5 * interval '1 millisecond'),
				"lastError" = $6, "updatedAt" = now()
			WHERE id = $1 AND version = $2 AND status = 'processing' AND "claimToken" = $3`,
			[job.id, job.version, job.claimToken, dead ? "dead" : "pending", retryMs, errorCode(error)],
		);
		if ((result.rowCount ?? 0) === 0) return "superseded";
		logger.warn(dead ? "external sync job dead-lettered" : "external sync job scheduled for retry", {
			...jobMetadata(job),
			errorCode: errorCode(error),
		});
		return dead ? "dead" : "retried";
	}
}

export async function reconcileExternalSyncJobs(
	options: {
		limit?: number;
		concurrency?: number;
		leaseMs?: number;
		maxAttempts?: number;
		baseRetryMs?: number;
		pool?: Connectable;
		adapters?: ExternalSyncAdapters;
		desiredState?: ExternalSyncDesiredState;
	} = {},
) {
	const pool = options.pool ?? dbPool;
	const jobs = await claimExternalSyncJobs({ limit: options.limit ?? 50, leaseMs: options.leaseMs ?? 60_000 }, pool);
	const counts = { claimed: jobs.length, succeeded: 0, retried: 0, dead: 0, superseded: 0 };
	let cursor = 0;
	const worker = async () => {
		while (cursor < jobs.length) {
			const job = jobs[cursor++];
			if (!job) return;
			const result = await processExternalSyncJob(job, {
				client: pool,
				adapters: options.adapters,
				desiredState: options.desiredState,
				maxAttempts: options.maxAttempts,
				baseRetryMs: options.baseRetryMs,
			});
			counts[result]++;
		}
	};
	await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, jobs.length) }, () => worker()));
	return counts;
}

function jobMetadata(job: ClaimedExternalSyncJob) {
	return { jobId: job.id, kind: job.kind, subjectId: job.subjectId, version: job.version, attempt: job.attemptCount };
}

function errorCode(error: unknown): string {
	if (error instanceof Error) return error.name.slice(0, 120);
	return "NonError";
}
