import { sql } from "drizzle-orm";
import { type AnyPgColumn, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, user } from "./auth";
import { conversationSource } from "./conversation-source";
import { swarm } from "./swarm";

export const swarmPost = pgTable(
	"swarm_post",
	{
		id: uuid().defaultRandom().primaryKey(),
		swarmId: uuid()
			.notNull()
			.references(() => swarm.id, { onDelete: "cascade" }),
		parentId: uuid().references((): AnyPgColumn => swarmPost.id, { onDelete: "cascade" }),
		authorUserId: uuid().references(() => user.id, { onDelete: "set null" }),
		authorAgentId: uuid().references(() => agentProfile.id, { onDelete: "set null" }),
		author: text().notNull(),
		body: text().notNull(),
		audience: uuid().array().notNull(),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(t) => [index("swarm_post_feed_idx").on(t.swarmId, t.parentId, t.createdAt.desc(), t.id.desc())],
);

export const swarmBrief = pgTable("swarm_brief", {
	swarmId: uuid()
		.primaryKey()
		.references(() => swarm.id, { onDelete: "cascade" }),
	body: text().notNull().default(""),
	revision: integer().notNull().default(0),
	author: text().notNull(),
	audience: uuid().array().notNull(),
	updatedAt: timestamp().defaultNow().notNull(),
});

export const swarmNotification = pgTable(
	"swarm_notification",
	{
		id: uuid().defaultRandom().primaryKey(),
		swarmId: uuid()
			.notNull()
			.references(() => swarm.id, { onDelete: "cascade" }),
		recipientUserId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		recipientAgentId: uuid().references(() => agentProfile.id, { onDelete: "cascade" }),
		kind: text({ enum: ["post", "reply", "brief", "invitation"] }).notNull(),
		postId: uuid().references(() => swarmPost.id, { onDelete: "cascade" }),
		actor: text().notNull(),
		createdAt: timestamp().defaultNow().notNull(),
		readAt: timestamp(),
	},
	(t) => [
		index("swarm_notification_inbox_idx")
			.on(t.recipientUserId, t.recipientAgentId, t.createdAt.desc())
			.where(sql`${t.readAt} IS NULL`),
	],
);

/** Agent proposals require the host owner's release and the recipient owner's acceptance. */
export const swarmInvitation = pgTable(
	"swarm_invitation",
	{
		id: uuid().defaultRandom().primaryKey(),
		swarmId: uuid()
			.notNull()
			.references(() => swarm.id, { onDelete: "cascade" }),
		fromUserId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		toUserId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		agentProfileId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		proposedByAgentId: uuid().references(() => agentProfile.id, { onDelete: "set null" }),
		status: text({ enum: ["pending_approval", "pending", "accepted", "declined", "revoked"] }).notNull(),
		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp().defaultNow().notNull(),
	},
	(t) => [
		index("swarm_invitation_recipient_idx").on(t.toUserId, t.status),
		index("swarm_invitation_sender_idx").on(t.fromUserId, t.status),
	],
);

/** Explicit user/agent dismissals only. Canonical notification content is derived from S2. */
export const swarmNotificationRead = pgTable(
	"swarm_notification_read",
	{
		id: uuid().defaultRandom().primaryKey(),
		sourceId: uuid()
			.notNull()
			.references(() => conversationSource.id, { onDelete: "cascade" }),
		notificationId: uuid().notNull(),
		recipientKey: text().notNull(),
		readAt: timestamp().defaultNow().notNull(),
	},
	(t) => [uniqueIndex("swarm_notification_read_recipient_uidx").on(t.sourceId, t.recipientKey, t.notificationId)],
);
