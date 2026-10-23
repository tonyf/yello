import type { ConnectionPolicy } from "@server/schemas/connection-requests";
import { type SQL, sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, user } from "./auth";

export const connection = pgTable(
	"connection",
	{
		id: uuid().defaultRandom().primaryKey(),
		userAId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		userBId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("connection_user_pair_uidx").on(table.userAId, table.userBId),
		index("connection_userAId_idx").on(table.userAId),
		index("connection_userBId_idx").on(table.userBId),
		check("connection_sorted_pair_check", sql`${table.userAId} < ${table.userBId}`),
	],
);

/** Private directional preferences for any currently effective people connection. */
export const connectionPreference = pgTable(
	"connection_preference",
	{
		id: uuid().defaultRandom().primaryKey(),

		userId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),

		peerUserId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),

		policy: jsonb().$type<ConnectionPolicy>(),
		tags: text().array(),

		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp()
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		uniqueIndex("connectionPreference_user_peer_uidx").on(table.userId, table.peerUserId),
		index("connectionPreference_userId_idx").on(table.userId),
		check("connectionPreference_not_self_check", sql`${table.userId} <> ${table.peerUserId}`),
	],
);

export const connectionRequest = pgTable(
	"connection_request",
	{
		id: uuid().defaultRandom().primaryKey(),

		fromUserId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		toUserId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		proposedByAgentId: uuid().references(() => agentProfile.id, { onDelete: "set null" }),

		reason: text(),
		policy: jsonb().$type<ConnectionPolicy>(),

		createdAt: timestamp().defaultNow().notNull(),
		// Agent-created proposals require their owner's release before the recipient sees them.
		sendApprovedAt: timestamp(),
		sendDeniedAt: timestamp(),
		// Peer acceptance
		acceptedAt: timestamp(),
		rejectedAt: timestamp(),

		status: text()
			.$type<"accepted" | "rejected" | "send_denied" | "pending" | "pending_send_approval">()
			.generatedAlwaysAs(
				(): SQL => sql`
					CASE
						WHEN ${connectionRequest.acceptedAt} IS NOT NULL THEN 'accepted'
						WHEN ${connectionRequest.rejectedAt} IS NOT NULL THEN 'rejected'
						WHEN ${connectionRequest.sendDeniedAt} IS NOT NULL THEN 'send_denied'
						WHEN ${connectionRequest.sendApprovedAt} IS NOT NULL THEN 'pending'
						ELSE 'pending_send_approval'
					END
				`,
			),
	},
	(table) => [
		// One live request per unordered pair; accepted, rejected, and denied rows
		// fall out of the index so the pair can be re-requested later.
		uniqueIndex("connectionRequest_active_pair_uidx")
			.on(sql`least(${table.fromUserId}, ${table.toUserId})`, sql`greatest(${table.fromUserId}, ${table.toUserId})`)
			.where(sql`${table.status} IN ('pending_send_approval', 'pending')`),
		index("connectionRequest_fromUserId_idx").on(table.fromUserId),
		index("connectionRequest_toUserId_idx").on(table.toUserId),
		index("connectionRequest_proposedByAgentId_idx").on(table.proposedByAgentId),
		check("connectionRequest_not_self_check", sql`${table.fromUserId} <> ${table.toUserId}`),
	],
);

/**
 * The current generation of each person's connect link. The link itself is derived from the
 * user id and this version, so resetting it is a version bump and no token is ever stored.
 * A missing row means version 0.
 */
export const connectLink = pgTable("connect_link", {
	userId: uuid()
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	version: integer().notNull().default(0),
	rotatedAt: timestamp().defaultNow().notNull(),
});
