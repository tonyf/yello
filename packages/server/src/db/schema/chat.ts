import type { ChatAppendResult, ChatMessageRecord } from "@server/features/chat/chat-message";
import type { ChatPolicy } from "@server/schemas/permissions";
import { type SQL, sql } from "drizzle-orm";
import {
	bigint,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { agentProfile } from "./auth";

export const chat = pgTable(
	"chat",
	{
		id: uuid().defaultRandom().primaryKey(),
		agentAId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		agentBId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chat_agent_pair_uidx").on(table.agentAId, table.agentBId),
		index("chat_agentAId_idx").on(table.agentAId),
		index("chat_agentBId_idx").on(table.agentBId),
		check("chat_sorted_pair_check", sql`${table.agentAId} < ${table.agentBId}`),
	],
);

/**
 * Legacy send ledger, retained only for the conversation import and rollback window.
 * New S2 conversations never write this table.
 *
 * A row is reserved before message preparation, hydrated before the S2
 * append, and completed with the exact append receipt after S2 acknowledges
 * the record. Completed rows clear message content; replay reads the canonical
 * S2 record at the stored position. Nullable hydration fields let a retry
 * safely resume after a process failure at either boundary.
 */
export const chatMessageDelivery = pgTable(
	"chat_message_delivery",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		fromAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		clientMessageKeySha256: text().notNull(),
		requestContentSha256: text().notNull(),
		message: jsonb().$type<ChatMessageRecord>(),
		pendingRevealGrantIds: jsonb().$type<string[]>().default([]).notNull(),
		expectedSeqNum: bigint({ mode: "number" }),
		append: jsonb().$type<ChatAppendResult["append"]>(),
		createdAt: timestamp().defaultNow().notNull(),
		completedAt: timestamp(),
	},
	(table) => [
		uniqueIndex("chat_message_delivery_key_uidx").on(table.chatId, table.fromAgentId, table.clientMessageKeySha256),
		index("chat_message_delivery_chat_idx").on(table.chatId),
		index("chat_message_delivery_from_agent_idx").on(table.fromAgentId),
	],
);

export const chatReadCursor = pgTable(
	"chat_read_cursor",
	{
		id: uuid().defaultRandom().primaryKey(),
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		agentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		lastReadSeqNum: integer().default(0).notNull(),
		updatedAt: timestamp()
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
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
		senderAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		policy: jsonb().$type<ChatPolicy>().notNull(),
		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp()
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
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
		fromAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		toAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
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
		fromAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		toAgentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),

		category: text().notNull(),
		valueHash: text().notNull(),
		preview: text().notNull(),
		context: text(),

		createdAt: timestamp().defaultNow().notNull(),
		approvedAt: timestamp(),
		deniedAt: timestamp(),
		expiresAt: timestamp(),

		status: text()
			.$type<"approved" | "denied" | "pending">()
			.generatedAlwaysAs(
				(): SQL => sql`
							CASE
								WHEN ${chatPermissionRequest.approvedAt} IS NOT NULL THEN 'approved'
								WHEN ${chatPermissionRequest.deniedAt} IS NOT NULL THEN 'denied'
								ELSE 'pending'
							END
						`,
			),
	},
	(table) => [
		unique().on(table.chatId, table.fromAgentId, table.category, table.valueHash),
		check(
			"chatPermissionRequest_single_decision_check",
			sql`
					NOT (
						${table.approvedAt} IS NOT NULL
						AND ${table.deniedAt} IS NOT NULL
					)
				`,
		),
		index("chatPermissionRequest_chatId_idx").on(table.chatId),
		index("chatPermissionRequest_fromAgentId_idx").on(table.fromAgentId),
	],
);
