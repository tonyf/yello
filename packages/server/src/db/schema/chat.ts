import type { DirectionalLayout } from "@server/protocol/directional";
import type { ChatPolicy } from "@server/schemas/permissions";
import { type SQL, sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
		storage: jsonb().$type<DirectionalLayout>(),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chat_agent_pair_uidx").on(table.agentAId, table.agentBId),
		index("chat_agentAId_idx").on(table.agentAId),
		index("chat_agentBId_idx").on(table.agentBId),
		index("chat_agentAId_createdAt_id_idx").on(table.agentAId, table.createdAt, table.id),
		index("chat_agentBId_createdAt_id_idx").on(table.agentBId, table.createdAt, table.id),
		check("chat_sorted_pair_check", sql`${table.agentAId} < ${table.agentBId}`),
	],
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

/** Infrequent ownership transitions only. Delivery progress lives in S2. */
export const chatWriter = pgTable(
	"chat_writer",
	{
		chatId: uuid()
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		agentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		generation: uuid().notNull(),
		ownerId: uuid().notNull(),
		context: text().notNull(),
		fencingToken: uuid().notNull(),
		status: text().$type<"pending" | "active">().notNull(),
	},
	(table) => [uniqueIndex("chat_writer_direction_uidx").on(table.chatId, table.agentId)],
);
