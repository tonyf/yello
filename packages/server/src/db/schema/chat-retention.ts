import { index, integer, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { chat } from "./chat";

/** Recheck current entitlements even when a plan changes outside Yello. */
export const chatRetention = pgTable(
	"chat_retention",
	{
		chatId: uuid()
			.primaryKey()
			.references(() => chat.id, { onDelete: "cascade" }),
		nextCheckAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		attempts: integer().default(0).notNull(),
		// Set by the worker that holds the job; cleared on completion and by re-enqueue.
		leaseToken: uuid(),
	},
	(table) => [index("chat_retention_nextCheckAt_idx").on(table.nextCheckAt)],
);
