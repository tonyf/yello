import { pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { chat } from "./chat";

/** Configuration and recovery hints only. Conversation records and delivery progress live elsewhere. */
export const conversationSource = pgTable(
	"conversation_source",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		mode: text({ enum: ["legacy", "s2", "migrating"] })
			.notNull()
			.default("legacy"),
		provisionedAt: timestamp(),
		snapshotSeqNum: text(),
		importId: uuid(),
		importManifestSeqNum: text(),
		createdAt: timestamp().notNull().defaultNow(),
	},
	(t) => [uniqueIndex("conversation_source_chat_uidx").on(t.chatId)],
);
