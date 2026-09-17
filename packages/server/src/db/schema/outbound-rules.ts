import type { OutboundRule, RuleResult } from "@server/protocol/outbound-rules";
import {
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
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

export const chatOutboundRuleRevision = pgTable(
	"chat_outbound_rule_revision",
	{
		ruleSetId: uuid()
			.notNull()
			.references(() => chatOutboundRuleSet.id, { onDelete: "cascade" }),
		revision: integer().notNull(),
		rules: jsonb().$type<OutboundRule[]>().notNull(),
		updatedByUserId: uuid().references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [primaryKey({ columns: [table.ruleSetId, table.revision] })],
);

export const chatOutboundEvaluation = pgTable(
	"chat_outbound_evaluation",
	{
		id: uuid().defaultRandom().primaryKey(),
		ruleSetId: uuid().notNull(),
		policyRevision: integer().notNull(),
		operationId: uuid().notNull(),
		contentDigest: text().notNull(),
		outcome: text()
			.$type<"allowed" | "rejected" | "uncertain" | "unavailable" | "too_large" | "plan_required">()
			.notNull(),
		results: jsonb().$type<RuleResult[]>().notNull(),
		requestedModel: text().notNull(),
		returnedModel: text(),
		decisionVersion: text().notNull(),
		latencyMs: integer().notNull(),
		inputTokens: integer(),
		outputTokens: integer(),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		foreignKey({
			columns: [table.ruleSetId, table.policyRevision],
			foreignColumns: [chatOutboundRuleRevision.ruleSetId, chatOutboundRuleRevision.revision],
		}).onDelete("cascade"),
		index("chat_outbound_evaluation_history_idx").on(table.ruleSetId, table.createdAt, table.id),
		index("chat_outbound_evaluation_retention_idx").on(table.createdAt),
	],
);
