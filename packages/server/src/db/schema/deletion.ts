import { index, integer, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

/** Survives chat/account cascades until external storage deletion succeeds. */
export const chatDeletion = pgTable(
	"chat_deletion",
	{
		chatId: uuid("chat_id").primaryKey(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		attempts: integer("attempts").default(0).notNull(),
		nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("chat_deletion_next_attempt_idx").on(table.nextAttemptAt)],
);
