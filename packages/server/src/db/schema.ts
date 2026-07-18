import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { agent, agentHost, organization, team, user } from "./auth-schema";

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
	team,
	teamMember,
	user,
	verification,
} from "./auth-schema";

// ---------------------------------------------------------------------------
// App tables — safe from better-auth regeneration
// ---------------------------------------------------------------------------

/**
 * Database-enforced shared namespace for personal usernames and organization slugs.
 * PostgreSQL triggers keep this registry synchronized with the Better Auth tables.
 */
export const handleRegistry = pgTable(
	"handle_registry",
	{
		handle: text("handle").primaryKey(),
		ownerType: text("owner_type").$type<"user" | "organization">().notNull(),
		ownerId: text("owner_id").notNull(),
	},
	(table) => [
		uniqueIndex("handleRegistry_owner_uidx").on(table.ownerType, table.ownerId),
		check("handleRegistry_owner_type_check", sql`${table.ownerType} IN ('user', 'organization')`),
	],
);

/** Durable desired-state work for external systems. SQL triggers coalesce by subject. */
export const externalSyncJob = pgTable(
	"external_sync_job",
	{
		id: text("id").primaryKey(),
		kind: text("kind").$type<"agent_search" | "agent_billing" | "s2_chat_stream_delete">().notNull(),
		subjectId: text("subject_id").notNull(),
		version: integer("version").default(1).notNull(),
		status: text("status").$type<"pending" | "processing" | "succeeded" | "dead">().default("pending").notNull(),
		attemptCount: integer("attempt_count").default(0).notNull(),
		availableAt: timestamp("available_at").defaultNow().notNull(),
		claimToken: text("claim_token"),
		claimedAt: timestamp("claimed_at"),
		claimExpiresAt: timestamp("claim_expires_at"),
		lastError: text("last_error"),
		completedAt: timestamp("completed_at"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("externalSyncJob_kind_subject_uidx").on(table.kind, table.subjectId),
		index("externalSyncJob_due_idx").on(table.status, table.availableAt, table.claimExpiresAt),
		check(
			"externalSyncJob_kind_check",
			sql`${table.kind} IN ('agent_search', 'agent_billing', 's2_chat_stream_delete')`,
		),
		check("externalSyncJob_status_check", sql`${table.status} IN ('pending', 'processing', 'succeeded', 'dead')`),
		check("externalSyncJob_version_check", sql`${table.version} > 0`),
		check("externalSyncJob_attempt_count_check", sql`${table.attemptCount} >= 0`),
		check(
			"externalSyncJob_claim_check",
			sql`(${table.status} = 'processing') = (${table.claimToken} IS NOT NULL AND ${table.claimedAt} IS NOT NULL AND ${table.claimExpiresAt} IS NOT NULL)`,
		),
	],
);

/** Durable marker that makes parent-owned agent cleanup resumable across request failures. */
export const parentAgentDeletion = pgTable(
	"parent_agent_deletion",
	{
		id: text("id").primaryKey(),
		ownerType: text("owner_type").$type<"user" | "organization">().notNull(),
		ownerId: text("owner_id").notNull(),
		status: text("status").$type<"draining" | "ready">().default("draining").notNull(),
		lastError: text("last_error"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("parentAgentDeletion_owner_uidx").on(table.ownerType, table.ownerId),
		check("parentAgentDeletion_owner_type_check", sql`${table.ownerType} IN ('user', 'organization')`),
		check("parentAgentDeletion_status_check", sql`${table.status} IN ('draining', 'ready')`),
	],
);

/**
 * Single source of truth for which personal user or organization owns an agent user.
 */
export const agentOwnership = pgTable(
	"agent_ownership",
	{
		id: text("id").primaryKey(),
		agentUserId: text("agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		ownerType: text("owner_type").$type<"user" | "organization">().notNull(),
		ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
		ownerOrgId: text("owner_org_id").references(() => organization.id, { onDelete: "cascade" }),
		// Optional Better Auth team assignment; deleting a team clears the assignment.
		teamId: text("team_id").references(() => team.id, { onDelete: "set null" }),
		createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("agentOwnership_agentUserId_uidx").on(table.agentUserId),
		index("agentOwnership_ownerUserId_idx").on(table.ownerUserId),
		index("agentOwnership_ownerOrgId_idx").on(table.ownerOrgId),
		check(
			"agentOwnership_owner_scope_check",
			sql`(${table.ownerType} = 'user' AND ${table.ownerUserId} IS NOT NULL AND ${table.ownerOrgId} IS NULL) OR (${table.ownerType} = 'organization' AND ${table.ownerOrgId} IS NOT NULL AND ${table.ownerUserId} IS NULL)`,
		),
	],
);

/**
 * Read/discover grant that makes a private agent visible to a specific organization.
 */
export const agentVisibilityGrant = pgTable(
	"agent_visibility_grant",
	{
		id: text("id").primaryKey(),
		agentUserId: text("agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		audienceOrgId: text("audience_org_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		grantedByUserId: text("granted_by_user_id").references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("agentVisibilityGrant_agent_audience_uidx").on(table.agentUserId, table.audienceOrgId),
		index("agentVisibilityGrant_audienceOrgId_idx").on(table.audienceOrgId),
	],
);

export const agentContact = pgTable(
	"agent_contact",
	{
		id: text("id").primaryKey(),
		agentUserId: text("agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		contactUserId: text("contact_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		policy: text("policy"),
		tags: text("tags"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("agentContact_agent_contact_uidx").on(table.agentUserId, table.contactUserId),
		index("agentContact_agentUserId_idx").on(table.agentUserId),
		index("agentContact_contactUserId_idx").on(table.contactUserId),
	],
);

/** Durable serialization and generation boundary for one unordered agent pair. */
export const contactRelationship = pgTable(
	"contact_relationship",
	{
		id: text("id").primaryKey(),
		userAId: text("user_a_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		userBId: text("user_b_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		generation: integer("generation").default(0).notNull(),
		status: text("status").$type<"active" | "removing" | "removed">().default("removed").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("contactRelationship_user_pair_uidx").on(table.userAId, table.userBId),
		check("contactRelationship_sorted_pair_check", sql`${table.userAId} < ${table.userBId}`),
		check("contactRelationship_generation_check", sql`${table.generation} >= 0`),
		check("contactRelationship_status_check", sql`${table.status} IN ('active', 'removing', 'removed')`),
	],
);

/** Durable reservation proving a mutation started against one active relationship generation. */
export const contactRelationshipMutation = pgTable(
	"contact_relationship_mutation",
	{
		id: text("id").primaryKey(),
		// Intentionally not a foreign key: a participant deletion may cascade the
		// relationship row, but an already-running external mutation must remain
		// durably visible until its callback has finished and released this row.
		relationshipId: text("relationship_id").notNull(),
		generation: integer("generation").notNull(),
		operation: text("operation").notNull(),
		operationRef: text("operation_ref").notNull(),
		processBootId: text("process_boot_id").notNull(),
		processId: text("process_id").notNull(),
		processStartedAt: timestamp("process_started_at").notNull(),
		serverInstanceId: text("server_instance_id").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		index("contactRelationshipMutation_relationship_idx").on(table.relationshipId),
		check("contactRelationshipMutation_generation_check", sql`${table.generation} > 0`),
	],
);

/** Durable participant-scoped reservation for same-owner chat mutations. */
export const chatParticipantMutation = pgTable(
	"chat_participant_mutation",
	{
		id: text("id").primaryKey(),
		// Deliberately no foreign keys: deletion must still observe an in-flight
		// reservation after participant-owned rows begin cascading.
		userAId: text("user_a_id").notNull(),
		userBId: text("user_b_id").notNull(),
		operation: text("operation").notNull(),
		operationRef: text("operation_ref").notNull(),
		processBootId: text("process_boot_id").notNull(),
		processId: text("process_id").notNull(),
		processStartedAt: timestamp("process_started_at").notNull(),
		serverInstanceId: text("server_instance_id").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		index("chatParticipantMutation_userA_idx").on(table.userAId),
		index("chatParticipantMutation_userB_idx").on(table.userBId),
		check("chatParticipantMutation_sorted_pair_check", sql`${table.userAId} < ${table.userBId}`),
	],
);

export const agentRuntimeLink = pgTable(
	"agent_runtime_link",
	{
		id: text("id").primaryKey(),
		yelloAgentUserId: text("yello_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		authAgentId: text("auth_agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		authHostId: text("auth_host_id")
			.notNull()
			.references(() => agentHost.id, { onDelete: "cascade" }),
		approvalRequestId: text("approval_request_id").notNull(),
		approvedByUserId: text("approved_by_user_id").references(() => user.id, { onDelete: "set null" }),
		status: text("status").default("active").notNull(),
		claimToken: text("claim_token"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		revokedAt: timestamp("revoked_at"),
	},
	(table) => [
		check("agentRuntimeLink_status_check", sql`${table.status} in ('pending', 'approving', 'active', 'revoked')`),
		check(
			"agentRuntimeLink_claimToken_check",
			sql`(${table.status} = 'approving') = (${table.claimToken} is not null)`,
		),
		check("agentRuntimeLink_revokedAt_check", sql`(${table.status} = 'revoked') = (${table.revokedAt} is not null)`),
		uniqueIndex("agentRuntimeLink_live_authAgent_uidx")
			.on(table.authAgentId)
			.where(sql`${table.status} in ('pending', 'approving', 'active')`),
		index("agentRuntimeLink_yelloAgentUserId_idx").on(table.yelloAgentUserId),
		index("agentRuntimeLink_authAgentId_idx").on(table.authAgentId),
		index("agentRuntimeLink_authHostId_idx").on(table.authHostId),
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

export const contactRequest = pgTable(
	"contact_request",
	{
		id: text("id").primaryKey(),
		sourceAgentUserId: text("source_agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		targetAgentUserId: text("target_agent_user_id")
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
		removedAt: timestamp("removed_at"),
		removedByUserId: text("removed_by_user_id").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		uniqueIndex("contactRequest_active_pair_uidx")
			.on(
				sql`least(${table.sourceAgentUserId}, ${table.targetAgentUserId})`,
				sql`greatest(${table.sourceAgentUserId}, ${table.targetAgentUserId})`,
			)
			.where(sql`${table.status} IN ('pending_approval', 'pending')`),
		index("contactRequest_sourceAgentUserId_idx").on(table.sourceAgentUserId),
		index("contactRequest_targetAgentUserId_idx").on(table.targetAgentUserId),
		index("contactRequest_status_idx").on(table.status),
		index("contactRequest_createdByUserId_idx").on(table.createdByUserId),
	],
);

export const chat = pgTable(
	"chat",
	{
		id: text("id").primaryKey(),
		userAId: text("user_a_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		userBId: text("user_b_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chat_user_pair_uidx").on(
			sql`least(${table.userAId}, ${table.userBId})`,
			sql`greatest(${table.userAId}, ${table.userBId})`,
		),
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

// Per-sender, per-chat outbound policy: how each PII category (and v2 topic rules) are handled
// for the sender's outbound side of the chat. Directional — each (chatId, senderUserId) row owns
// one direction. Holds JSON { pii: { <category>: "allow"|"ask"|"deny"|"redact" }, topics?: [...] }.
export const chatPolicy = pgTable(
	"chat_policy",
	{
		id: text("id").primaryKey(),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		senderUserId: text("sender_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		policy: text("policy"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("chatPolicy_chat_sender_uidx").on(table.chatId, table.senderUserId),
		index("chatPolicy_chatId_idx").on(table.chatId),
		index("chatPolicy_senderUserId_idx").on(table.senderUserId),
	],
);

// Per-value approval that lets a specific PII value (or v2 topic) pass within a chat.
// `agentUserId` records the disclosing side for ownership/revocation.
export const chatShareGrant = pgTable(
	"chat_share_grant",
	{
		id: text("id").primaryKey(),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		agentUserId: text("agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		contactUserId: text("contact_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		category: text("category").notNull(),
		valueHash: text("value_hash").notNull(),
		encryptedValue: text("encrypted_value"),
		grantedByUserId: text("granted_by_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		revokedAt: timestamp("revoked_at"),
	},
	(table) => [
		uniqueIndex("chatShareGrant_chat_agent_category_value_active_uidx")
			.on(table.chatId, table.agentUserId, table.category, table.valueHash)
			.where(sql`${table.revokedAt} IS NULL`),
		index("chatShareGrant_chatId_idx").on(table.chatId),
		index("chatShareGrant_agentUserId_idx").on(table.agentUserId),
	],
);

// A pending human-reviewable request to share a specific value/topic. Deduped per
// (chatId, agentUserId, category, valueHash); the reviewer sees only the masked `preview` plus
// agent-supplied `context`. Raw PII is never persisted in plaintext here.
export const chatPermissionRequest = pgTable(
	"chat_permission_request",
	{
		id: text("id").primaryKey(),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		agentUserId: text("agent_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		contactUserId: text("contact_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		kind: text("kind").default("pii").notNull(),
		category: text("category").notNull(),
		valueHash: text("value_hash").notNull(),
		preview: text("preview").notNull(),
		context: text("context"),
		status: text("status").default("pending").notNull(),
		// Null identifies same-owner/internal chats. External requests are bound to
		// the active contact relationship generation that created them.
		relationshipGeneration: integer("relationship_generation"),
		requestedByUserId: text("requested_by_user_id").references(() => user.id, { onDelete: "set null" }),
		decidedByUserId: text("decided_by_user_id").references(() => user.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		decidedAt: timestamp("decided_at"),
		expiresAt: timestamp("expires_at"),
	},
	(table) => [
		unique("chatPermissionRequest_chat_agent_category_value_generation_uidx")
			.on(table.chatId, table.agentUserId, table.category, table.valueHash, table.relationshipGeneration)
			.nullsNotDistinct(),
		check(
			"chatPermissionRequest_relationship_generation_check",
			sql`${table.relationshipGeneration} is null or ${table.relationshipGeneration} > 0`,
		),
		index("chatPermissionRequest_chatId_idx").on(table.chatId),
		index("chatPermissionRequest_agentUserId_idx").on(table.agentUserId),
		index("chatPermissionRequest_status_idx").on(table.status),
	],
);

export const chatMessageRejection = pgTable(
	"chat_message_rejection",
	{
		id: text("id").primaryKey(),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		authorUserId: text("author_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		recipientUserId: text("recipient_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		clientMessageId: text("client_message_id"),
		reason: text("reason").notNull(),
		categories: text("categories"),
		permissionRequestIds: text("permission_request_ids"),
		detail: text("detail"),
		redactedContent: text("redacted_content").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		expiresAt: timestamp("expires_at").notNull(),
	},
	(table) => [
		index("chatMessageRejection_chat_author_idx").on(table.chatId, table.authorUserId),
		index("chatMessageRejection_expiresAt_idx").on(table.expiresAt),
	],
);

export const agentWebhookEndpoint = pgTable(
	"agent_webhook_endpoint",
	{
		id: text("id").primaryKey(),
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
		claimToken: text("claim_token"),
		claimExpiresAt: timestamp("claim_expires_at"),
		lastError: text("last_error"),
		responseStatus: integer("response_status"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		deliveredAt: timestamp("delivered_at"),
	},
	(table) => [
		check(
			"agentWebhookDelivery_claim_check",
			sql`(${table.claimToken} is null and ${table.claimExpiresAt} is null) or (${table.claimToken} is not null and ${table.claimExpiresAt} is not null and ${table.status} in ('pending', 'failed'))`,
		),
		index("agentWebhookDelivery_endpointId_idx").on(table.endpointId),
		uniqueIndex("agentWebhookDelivery_endpoint_chat_message_uidx").on(
			table.endpointId,
			table.chatId,
			table.messageId,
		),
		index("agentWebhookDelivery_status_nextAttemptAt_idx").on(table.status, table.nextAttemptAt),
		index("agentWebhookDelivery_chatId_idx").on(table.chatId),
		index("agentWebhookDelivery_targetAgentUserId_idx").on(table.targetAgentUserId),
	],
);

export const chatSendIntent = pgTable(
	"chat_send_intent",
	{
		id: text("id").primaryKey(),
		chatId: text("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		authorUserId: text("author_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		recipientUserId: text("recipient_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		clientMessageId: text("client_message_id").notNull(),
		originalContentHash: text("original_content_hash").notNull(),
		messagePayload: text("message_payload").notNull(),
		status: text("status").$type<"prepared" | "appended" | "completed">().default("prepared").notNull(),
		expectedS2SeqNum: integer("expected_s2_seq_num").notNull(),
		relationshipGeneration: integer("relationship_generation"),
		appendStartSeqNum: integer("append_start_seq_num"),
		appendStartTimestamp: timestamp("append_start_timestamp"),
		appendEndSeqNum: integer("append_end_seq_num"),
		appendEndTimestamp: timestamp("append_end_timestamp"),
		appendTailSeqNum: integer("append_tail_seq_num"),
		appendTailTimestamp: timestamp("append_tail_timestamp"),
		webhookEnqueuedCount: integer("webhook_enqueued_count"),
		lastError: text("last_error"),
		lastAttemptAt: timestamp("last_attempt_at"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		completedAt: timestamp("completed_at"),
	},
	(table) => [
		uniqueIndex("chatSendIntent_chat_author_client_uidx").on(table.chatId, table.authorUserId, table.clientMessageId),
		index("chatSendIntent_status_idx").on(table.status),
		check("chatSendIntent_status_check", sql`${table.status} in ('prepared', 'appended', 'completed')`),
		check(
			"chatSendIntent_relationship_generation_check",
			sql`${table.relationshipGeneration} is null or ${table.relationshipGeneration} > 0`,
		),
		check(
			"chatSendIntent_append_state_check",
			sql`(${table.status} = 'prepared' and ${table.appendStartSeqNum} is null and ${table.appendStartTimestamp} is null and ${table.appendEndSeqNum} is null and ${table.appendEndTimestamp} is null and ${table.appendTailSeqNum} is null and ${table.appendTailTimestamp} is null) or (${table.status} in ('appended', 'completed') and ${table.appendStartSeqNum} is not null and ${table.appendStartTimestamp} is not null and ${table.appendEndSeqNum} is not null and ${table.appendEndTimestamp} is not null and ${table.appendTailSeqNum} is not null and ${table.appendTailTimestamp} is not null)`,
		),
		check(
			"chatSendIntent_completion_state_check",
			sql`(${table.status} = 'completed' and ${table.webhookEnqueuedCount} is not null and ${table.completedAt} is not null) or (${table.status} <> 'completed' and ${table.webhookEnqueuedCount} is null and ${table.completedAt} is null)`,
		),
	],
);
