import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agent } from "./auth";

export const chat = pgTable(
	"chat",
	{
		id: uuid().defaultRandom().primaryKey(),
		agentAId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		agentBId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chat_user_pair_uidx").on(table.agentAId, table.agentBId),
		index().on(table.agentAId),
		index().on(table.agentBId),
		check("chat_sorted_pair_check", sql`${table.agentAId} < ${table.agentBId}`),
	],
);

export const chatReadCursor = pgTable(
	"chat_read_cursor",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		agentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		lastReadSeqNum: integer().default(0).notNull(),
		updatedAt: timestamp().defaultNow().notNull(),
	},
	(table) => [uniqueIndex().on(table.chatId, table.agentId), index().on(table.chatId), index().on(table.agentId)],
);

export const chatPolicy = pgTable(
	"chat_policy",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		senderAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		policy: text().notNull(),
		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chat_policy_chat_sender_uidx").on(table.chatId, table.senderAgentId),
		index().on(table.senderAgentId),
	],
);

export const chatShareGrant = pgTable(
	"chat_share_grant",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		fromAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		toAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		//
		category: text().notNull(),
		valueHash: text().notNull(),
		encryptedValue: text(),
		createdAt: timestamp().defaultNow().notNull(),
		revokedAt: timestamp(),
	},
	(table) => [
		uniqueIndex()
			.on(table.chatId, table.fromAgentId, table.category, table.valueHash)
			.where(sql`${table.revokedAt} IS NULL`),
		index().on(table.chatId),
		index().on(table.fromAgentId),
	],
);

export const chatPermissionRequest = pgTable(
	"chat_permission_request",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		fromAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		toAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		//
		category: text().notNull(),
		valueHash: text().notNull(),
		preview: text().notNull(),
		context: text(),
		relationshipGeneration: integer(),
		// Infer status from timestamps
		createdAt: timestamp().defaultNow().notNull(),
		approvedAt: timestamp(),
		deniedAt: timestamp(),
		expiresAt: timestamp(),
	},
	(table) => [
		unique()
			.on(table.chatId, table.fromAgentId, table.category, table.valueHash, table.relationshipGeneration)
			.nullsNotDistinct(),
		check(
			"chatPermissionRequest_relationship_generation_check",
			sql`${table.relationshipGeneration} IS NULL OR ${table.relationshipGeneration} > 0`,
		),
		check(
			"chatPermissionRequest_single_decision_check",
			sql`NOT (${table.approvedAt} IS NOT NULL AND ${table.deniedAt} IS NOT NULL)`,
		),
		index().on(table.chatId),
		index().on(table.fromAgentId),
	],
);
