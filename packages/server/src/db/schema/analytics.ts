import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";

/** Retains retired agent ownership solely for account analytics erasure. */
export const analyticsAgentIdentity = pgTable(
	"analytics_agent_identity",
	{
		agentProfileId: uuid("agent_profile_id").primaryKey(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [index("analytics_agent_identity_user_id_idx").on(table.userId)],
);

export const analyticsPreference = pgTable("analytics_preference", {
	userId: uuid("user_id")
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	choice: text("choice", { enum: ["granted", "denied"] }).notNull(),
	version: text("version").notNull(),
	revision: uuid("revision").notNull(),
	// Legacy browser identity retained for erasure; new captures use userId.
	distinctId: uuid("distinct_id"),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Minimal evidence of each choice; removed on account closure. */
export const analyticsConsentRecord = pgTable("analytics_consent_record", {
	revision: uuid("revision").primaryKey(),
	userId: uuid("user_id")
		.notNull()
		.references(() => user.id, { onDelete: "cascade" }),
	choice: text("choice", { enum: ["granted", "denied"] }).notNull(),
	version: text("version").notNull(),
	wording: text("wording").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** No user FK: provider deletion must survive account closure. */
export const analyticsDeletion = pgTable(
	"analytics_deletion",
	{
		distinctId: uuid("distinct_id").primaryKey(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		attempts: integer("attempts").default(0).notNull(),
		status: text("status", { enum: ["pending", "needs_review", "accepted"] })
			.default("pending")
			.notNull(),
		nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("analytics_deletion_status_next_attempt_idx").on(table.status, table.nextAttemptAt)],
);
