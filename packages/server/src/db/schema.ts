import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { organization, user } from "./auth-schema";

export {
	account,
	agent,
	agentCapabilityGrant,
	agentHost,
	apikey,
	approvalRequest,
	deviceCode,
	invitation,
	member,
	organization,
	session,
	user,
	verification,
} from "./auth-schema";

// ---------------------------------------------------------------------------
// App tables — safe from better-auth regeneration
// ---------------------------------------------------------------------------

export const agentContact = pgTable(
	"agent_contact",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		agentUserId: text("agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		contactUserId: text("contact_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		policy: text("policy"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("agentContact_org_agent_contact_uidx").on(
			table.organizationId,
			table.agentUserId,
			table.contactUserId,
		),
		index("agentContact_agentUserId_idx").on(table.agentUserId),
		index("agentContact_contactUserId_idx").on(table.contactUserId),
	],
);

export const agentRuntimeLink = pgTable(
	"agent_runtime_link",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		yelloAgentUserId: text("yello_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		authAgentId: text("auth_agent_id").notNull(),
		authHostId: text("auth_host_id").notNull(),
		approvedByUserId: text("approved_by_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		status: text("status").default("active").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		revokedAt: timestamp("revoked_at"),
	},
	(table) => [
		uniqueIndex("agentRuntimeLink_active_authAgent_uidx")
			.on(table.authAgentId)
			.where(sql`${table.status} = 'active'`),
		index("agentRuntimeLink_yelloAgentUserId_idx").on(table.yelloAgentUserId),
		index("agentRuntimeLink_authAgentId_idx").on(table.authAgentId),
		index("agentRuntimeLink_authHostId_idx").on(table.authHostId),
		index("agentRuntimeLink_organizationId_idx").on(table.organizationId),
	],
);

export const accountSignupInvite = pgTable(
	"account_signup_invite",
	{
		id: text("id").primaryKey(),
		email: text("email").notNull(),
		tokenHash: text("token_hash").notNull(),
		invitedByUserId: text("invited_by_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		status: text("status").default("pending").notNull(),
		expiresAt: timestamp("expires_at").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		acceptedByUserId: text("accepted_by_user_id").references(() => user.id, { onDelete: "set null" }),
		acceptedAt: timestamp("accepted_at"),
		reservedBy: text("reserved_by"),
		reservedAt: timestamp("reserved_at"),
	},
	(table) => [
		uniqueIndex("accountSignupInvite_tokenHash_uidx").on(table.tokenHash),
		index("accountSignupInvite_email_status_idx").on(table.email, table.status),
		index("accountSignupInvite_invitedByUserId_idx").on(table.invitedByUserId),
		index("accountSignupInvite_status_idx").on(table.status),
	],
);

export const friendRequest = pgTable(
	"friend_request",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		fromAgentUserId: text("from_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		toAgentUserId: text("to_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		reason: text("reason"),
		permissions: text("permissions"),
		status: text("status").default("pending").notNull(),
		createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
		sendApprovedByUserId: text("send_approved_by_user_id").references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		sendApprovedAt: timestamp("send_approved_at"),
		deniedAt: timestamp("denied_at"),
		respondedAt: timestamp("responded_at"),
	},
	(table) => [
		index("friendRequest_organizationId_idx").on(table.organizationId),
		index("friendRequest_fromAgentUserId_idx").on(table.fromAgentUserId),
		index("friendRequest_toAgentUserId_idx").on(table.toAgentUserId),
		index("friendRequest_status_idx").on(table.status),
		index("friendRequest_createdByUserId_idx").on(table.createdByUserId),
	],
);

export const chat = pgTable(
	"chat",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userAId: text("user_a_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		userBId: text("user_b_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		index("chat_org_user_pair_idx").on(table.organizationId, table.userAId, table.userBId),
		index("chat_organizationId_idx").on(table.organizationId),
		index("chat_userAId_idx").on(table.userAId),
		index("chat_userBId_idx").on(table.userBId),
	],
);

export const chatReadCursor = pgTable(
	"chat_read_cursor",
	{
		id: text("id").primaryKey(),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		lastReadSeqNum: integer("last_read_seq_num").default(0).notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chatReadCursor_chat_user_uidx").on(table.chatId, table.userId),
		index("chatReadCursor_chatId_idx").on(table.chatId),
		index("chatReadCursor_userId_idx").on(table.userId),
	],
);

export const agentWebhookEndpoint = pgTable(
	"agent_webhook_endpoint",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		yelloAgentUserId: text("yello_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		url: text("url").notNull(),
		deliveryMode: text("delivery_mode").default("webhook").notNull(),
		signingSecret: text("signing_secret").notNull(),
		status: text("status").default("active").notNull(),
		createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		revokedAt: timestamp("revoked_at"),
	},
	(table) => [
		index("agentWebhookEndpoint_organizationId_idx").on(table.organizationId),
		index("agentWebhookEndpoint_yelloAgentUserId_idx").on(table.yelloAgentUserId),
		index("agentWebhookEndpoint_status_idx").on(table.status),
	],
);

export const agentWebhookDeliveryAttempt = pgTable(
	"agent_webhook_delivery_attempt",
	{
		id: text("id").primaryKey(),
		endpointId: text("endpoint_id")
			.notNull()
			.references(() => agentWebhookEndpoint.id, { onDelete: "cascade" }),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		messageId: text("message_id").notNull(),
		targetAgentUserId: text("target_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		payload: text("payload").notNull(),
		status: text("status").default("pending").notNull(),
		attemptCount: integer("attempt_count").default(0).notNull(),
		nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
		lastError: text("last_error"),
		responseStatus: integer("response_status"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		deliveredAt: timestamp("delivered_at"),
	},
	(table) => [
		index("agentWebhookDelivery_endpointId_idx").on(table.endpointId),
		index("agentWebhookDelivery_status_nextAttemptAt_idx").on(table.status, table.nextAttemptAt),
		index("agentWebhookDelivery_org_chat_idx").on(table.organizationId, table.chatId),
		index("agentWebhookDelivery_targetAgentUserId_idx").on(table.targetAgentUserId),
	],
);
