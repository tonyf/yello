import { db, dbPool } from "@server/db";
import * as schema from "@server/db/schema";
import { getAgentBillingUsage, trackAgentBillingDifference } from "@server/features/billing";
import { chatStreamName, deleteStream } from "@server/infra/s2";
import { logger } from "@server/infra/logger";
import { syncAgentDirectorySearchDocumentByUserId } from "@server/infra/search";
import { and, count, eq, or } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

export type ExternalSyncJobKind = "agent_search" | "agent_billing" | "s2_chat_stream_delete";

export type ClaimedExternalSyncJob = {
	id: string;
	kind: ExternalSyncJobKind;
	subjectId: string;
	version: number;
	attemptCount: number;
	claimToken: string;
};

type Queryable = Pick<PoolClient, "query">;
type Connectable = Pick<Pool, "connect" | "query">;

export type ExternalSyncAdapters = {
	search: {
		reconcileAgent(subjectId: string): Promise<void>;
	};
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
	search: {
		async reconcileAgent(subjectId) {
			const result = await syncAgentDirectorySearchDocumentByUserId(subjectId);
			if (!result.ok) throw new Error("agent_search_provider_error", { cause: result.reason });
			if (result.action === "skipped") {
				const error = new Error(result.reason);
				error.name = "ExternalSyncProviderUnavailableError";
				throw error;
			}
		},
	},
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
			.from(schema.agentOwnership)
			.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
			.where(
				and(
					eq(schema.user.role, "agent"),
					or(eq(schema.agentOwnership.ownerUserId, subjectId), eq(schema.agentOwnership.ownerOrgId, subjectId)),
				),
			);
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
			kind: ExternalSyncJobKind;
			subjectId: string;
			version: number;
			attemptCount: number;
			claimToken: string;
		}>(
			`WITH claimable AS (
				SELECT id
				FROM external_sync_job
				WHERE (status IN ('pending', 'dead') AND available_at <= now())
					OR (status = 'processing' AND claim_expires_at <= now())
				ORDER BY available_at, created_at, id
				FOR UPDATE SKIP LOCKED
				LIMIT $1
			)
			UPDATE external_sync_job AS job
			SET status = 'processing',
				attempt_count = job.attempt_count + 1,
				claim_token = md5(random()::text || clock_timestamp()::text || job.id),
				claimed_at = now(),
				claim_expires_at = now() + ($2 * interval '1 millisecond'),
				updated_at = now()
			FROM claimable
			WHERE job.id = claimable.id
			RETURNING job.id, job.kind, job.subject_id AS "subjectId", job.version,
				job.attempt_count AS "attemptCount", job.claim_token AS "claimToken"`,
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
	try {
		if (job.kind === "agent_search") {
			await adapters.search.reconcileAgent(job.subjectId);
		} else if (job.kind === "agent_billing") {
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
			SET status = 'succeeded', claim_token = NULL, claimed_at = NULL,
				claim_expires_at = NULL, last_error = NULL, completed_at = now(), updated_at = now()
			WHERE id = $1 AND version = $2 AND status = 'processing' AND claim_token = $3`,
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
			SET status = $4, claim_token = NULL, claimed_at = NULL, claim_expires_at = NULL,
				available_at = now() + ($5 * interval '1 millisecond'),
				last_error = $6, updated_at = now()
			WHERE id = $1 AND version = $2 AND status = 'processing' AND claim_token = $3`,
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
