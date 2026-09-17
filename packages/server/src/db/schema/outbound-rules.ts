import type { OutboundRule } from "@server/protocol/outbound-rules";
import { integer, jsonb, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, user } from "./auth";
import { chat } from "./chat";

export const chatOutboundRuleSet = pgTable(
	"chat_outbound_rule_set",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		senderAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		revision: integer().notNull(),
		rules: jsonb().$type<OutboundRule[]>().notNull(),
		updatedByUserId: uuid().references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp().defaultNow().notNull(),
	},
	(table) => [uniqueIndex("chat_outbound_rule_set_direction_uidx").on(table.chatId, table.senderAgentId)],
);
