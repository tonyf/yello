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
	},
	(table) => [index("chat_retention_nextCheckAt_idx").on(table.nextCheckAt)],
);
