import { sql, isNull, and } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { agent, agentHost, approvalRequest, organization, team, user } from "./auth";


/** Durable desired-state work for external systems. SQL triggers coalesce by subject. */
export const externalSyncJob = pgTable(
	"external_sync_job",
	{
		id: text().primaryKey(),
		kind: text({ enum: ["agent_search", "agent_billing", "s2_chat_stream_delete"] }).notNull(),
		subjectId: text().notNull(),
		version: integer().default(1).notNull(),
		status: text({ enum: ["pending", "processing", "succeeded", "dead"] })
			.default("pending")
			.notNull(),
		attemptCount: integer().default(0).notNull(),
		availableAt: timestamp().defaultNow().notNull(),
		claimToken: text(),
		claimedAt: timestamp(),
		claimExpiresAt: timestamp(),
		lastError: text(),
		completedAt: timestamp(),
		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex().on(table.kind, table.subjectId),
		index().on(table.status, table.availableAt, table.claimExpiresAt),
		check(
			"externalSyncJob_kind_check",
			sql`${table.kind} IN ('agent_search', 'agent_billing', 's2_chat_stream_delete')`,
		),
		check("externalSyncJob_status_check", sql`${table.status} IN ('pending', 'processing', 'succeeded', 'dead')`),
		check("externalSyncJob_version_check", sql`${table.version} > 0`),
		check("externalSyncJob_attempt_count_check", sql`${table.attemptCount} >= 0`),
		check(
			"externalSyncJob_claim_check",
			sql`(${table.status} = 'processing') = (${table.claimToken} IS NOT NULL AND ${table.claimedAt} IS NOT NULL AND ${table.claimExpiresAt} IS NOT NULL)`,
		),
	],
);
