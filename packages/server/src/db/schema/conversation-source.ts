import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { chat } from "./chat";
import { swarm } from "./swarm";

/** Configuration and recovery hints only. Conversation records and delivery progress live elsewhere. */
export const conversationSource = pgTable(
	"conversation_source",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid().references(() => chat.id, { onDelete: "cascade" }),
		swarmId: uuid().references(() => swarm.id, { onDelete: "cascade" }),
		mode: text({ enum: ["legacy", "s2", "migrating", "postgres"] })
			.notNull()
			.default("legacy"),
		provisionedAt: timestamp(),
		snapshotSeqNum: text(),
		importId: uuid(),
		importManifestSeqNum: text(),
		createdAt: timestamp().notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("conversation_source_chat_uidx").on(t.chatId),
		uniqueIndex("conversation_source_swarm_uidx").on(t.swarmId),
		check("conversation_source_resource_check", sql`(${t.chatId} IS NULL) <> (${t.swarmId} IS NULL)`),
	],
);
