import { primaryKey, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Retain the minimal contract evidence through account closure. No content,
 * email address, IP address, or credentials are stored in this legal record.
 */
export const legalAcceptance = pgTable(
	"legal_acceptance",
	{
		scopeId: uuid("scope_id").notNull(),
		scopeType: text("scope_type", { enum: ["user", "organization"] }).notNull(),
		version: text("version").notNull(),
		userId: uuid("user_id").notNull(),
		documentDigest: text("document_digest").notNull(),
		acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
		action: text("action").notNull().default("accept_terms_and_acknowledge_privacy"),
	},
	(table) => [primaryKey({ columns: [table.scopeId, table.scopeType, table.version] })],
);
