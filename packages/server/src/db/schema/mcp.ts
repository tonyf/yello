import { sql } from "drizzle-orm";
import {
	boolean,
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
import { agentAuth, agentHost, agentProfile, session, user } from "./auth";
import { eventDelivery, eventSubscription } from "./events";
import { oauthClient } from "./oauth";

/** Stable account namespace; a reconnect changes consent, never chat identity. */
export const mcpCloudConnection = pgTable(
	"mcp_cloud_connection",
	{
		id: uuid().defaultRandom().primaryKey(),
		userId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		clientId: text()
			.notNull()
			.references(() => oauthClient.clientId, { onDelete: "cascade" }),
		resource: text().notNull(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		revokedAt: timestamp({ withTimezone: true }),
	},
	(t) => [unique("mcp_cloud_connection_namespace").on(t.userId, t.clientId, t.resource)],
);

/** SET NULL preserves the correlation tombstone when an owner deletes a profile/runtime. */
export const mcpChatBinding = pgTable(
	"mcp_chat_binding",
	{
		id: uuid().defaultRandom().primaryKey(),
		connectionId: uuid()
			.notNull()
			.references(() => mcpCloudConnection.id, { onDelete: "cascade" }),
		conversationKey: text().notNull(),
		profileId: uuid().references(() => agentProfile.id, { onDelete: "set null" }),
		runtimeId: uuid().references(() => agentAuth.id, { onDelete: "set null" }),
		consentGrantId: uuid().notNull(),
		capabilityCeiling: text().array().notNull(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		lastActiveAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		deletedAt: timestamp({ withTimezone: true }),
		foregroundActionId: uuid(),
		monitorHeadId: uuid(),
		journalPosition: integer().default(0).notNull(),
		prunedThrough: integer().default(0).notNull(),
		discoveryCursor: text(),
		lastScanAt: timestamp({ withTimezone: true })
			.default(sql`'epoch'::timestamptz`)
			.notNull(),
	},
	(t) => [
		unique("mcp_chat_binding_conversation").on(t.connectionId, t.conversationKey),
		unique("mcp_chat_binding_profile").on(t.profileId),
	],
);

/** Server-only signing material, never exposed through profile or Agent Auth metadata. */
export const mcpManagedRuntime = pgTable("mcp_managed_runtime", {
	runtimeId: uuid("runtime_id")
		.primaryKey()
		.references(() => agentAuth.id, { onDelete: "cascade" }),
	profileId: uuid("profile_id")
		.notNull()
		.unique()
		.references(() => agentProfile.id, { onDelete: "cascade" }),
	hostId: text("host_id")
		.notNull()
		.references(() => agentHost.id, { onDelete: "cascade" }),
	authorizationKey: text("authorization_key").notNull().unique(),
	keys: text("keys").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** An owner-approved, immutable runtime binding; OAuth alone never selects an acting agent. */
export const mcpAgentGrant = pgTable(
	"mcp_agent_grant",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		authorizationKey: text("authorization_key").unique(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		clientId: text("client_id")
			.notNull()
			.references(() => oauthClient.clientId, { onDelete: "cascade" }),
		sessionId: uuid("session_id")
			.notNull()
			.references(() => session.id, { onDelete: "cascade" }),
		resource: text("resource").notNull(),
		connectionId: uuid().references(() => mcpCloudConnection.id, { onDelete: "cascade" }),
		provisionChatAgents: boolean().default(false).notNull(),
		profileId: uuid("profile_id").references(() => agentProfile.id, { onDelete: "cascade" }),
		runtimeId: uuid("runtime_id").references(() => agentAuth.id, { onDelete: "cascade" }),
		approvedScopes: text("approved_scopes").array().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
	},
	(table) => [
		index("mcp_agent_grant_principal_idx").on(table.userId, table.clientId, table.sessionId),
		check(
			"mcp_agent_grant_mode",
			sql`(${table.connectionId} is null and ${table.profileId} is not null and ${table.runtimeId} is not null and not ${table.provisionChatAgents}) or (${table.connectionId} is not null and ${table.profileId} is null and ${table.runtimeId} is null and ${table.provisionChatAgents})`,
		),
	],
);

/** Durable discovery/intake progress is independent of native receiving receipts. */
export const mcpCloudCheckpoint = pgTable(
	"mcp_cloud_checkpoint",
	{
		id: uuid().defaultRandom().primaryKey(),
		bindingId: uuid()
			.notNull()
			.references(() => mcpChatBinding.id, { onDelete: "cascade" }),
		chatId: uuid().notNull(),
		streamId: text().notNull(),
		generation: text().notNull(),
		position: text().notNull(),
		status: text().$type<"active" | "gap">().default("active").notNull(),
		gapEvidence: jsonb()
			.$type<{ from: string; through: string | null; at: string; resumedByPolicyId: string | null }[]>()
			.default([])
			.notNull(),
		updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	},
	(t) => [unique("mcp_cloud_checkpoint_source").on(t.bindingId, t.chatId, t.streamId, t.generation)],
);

export const mcpCloudMessage = pgTable(
	"mcp_cloud_message",
	{
		id: uuid().defaultRandom().primaryKey(),
		bindingId: uuid()
			.notNull()
			.references(() => mcpChatBinding.id, { onDelete: "cascade" }),
		chatId: uuid().notNull(),
		sourceIdentity: text().notNull(),
		streamKey: text().notNull(),
		streamId: text().notNull(),
		generation: text().notNull(),
		position: text().notNull(),
		journalPosition: integer().notNull(),
		automated: boolean().default(false).notNull(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		expiresAt: timestamp({ withTimezone: true }).notNull(),
	},
	(t) => [
		unique("mcp_cloud_message_source").on(t.bindingId, t.sourceIdentity),
		unique("mcp_cloud_message_order").on(t.bindingId, t.journalPosition),
	],
);

/** Logical monitor/configuration and immutable versions survive transport replacement. */
export const mcpCloudMonitor = pgTable(
	"mcp_cloud_monitor",
	{
		logicalId: uuid().notNull(),
		id: uuid().defaultRandom().primaryKey(),
		bindingId: uuid()
			.notNull()
			.references(() => mcpChatBinding.id, { onDelete: "cascade" }),
		revision: integer().default(1).notNull(),
		intentDigest: text().notNull(),
		policyId: uuid().notNull(),
		predecessorId: uuid().unique(),
		setupPredecessorId: uuid(),
		setupRevision: integer(),
		transitionId: uuid(),
		successorId: uuid(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	},
	(t) => [
		unique("mcp_cloud_monitor_transition").on(t.bindingId, t.transitionId),
		unique("mcp_cloud_monitor_setup_reservation").on(t.setupPredecessorId, t.setupRevision),
	],
);

export const mcpCloudPolicy = pgTable("mcp_cloud_policy", {
	id: uuid().primaryKey(),
	monitorId: uuid()
		.notNull()
		.references(() => mcpCloudMonitor.id, { onDelete: "cascade" }),
	logicalSubscriptionId: uuid().notNull(),
	bindingId: uuid()
		.notNull()
		.references(() => mcpChatBinding.id, { onDelete: "cascade" }),
	eventName: text().notNull(),
	instruction: text().notNull(),
	chatId: uuid(),
	startPositions: jsonb().$type<Record<string, string>>().notNull(),
	endPositions: jsonb().$type<Record<string, string>>(),
	slots: jsonb().$type<{ id: string; kind: "send_message"; chatId: string | null }[]>().notNull(),
	activationPosition: integer().notNull(),
	prunedThrough: integer().default(0).notNull(),
	createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	revokedAt: timestamp({ withTimezone: true }),
});

export const mcpCloudProcessing = pgTable(
	"mcp_cloud_processing",
	{
		id: uuid().defaultRandom().primaryKey(),
		bindingId: uuid()
			.notNull()
			.references(() => mcpChatBinding.id, { onDelete: "cascade" }),
		policyId: uuid()
			.notNull()
			.references(() => mcpCloudPolicy.id, { onDelete: "cascade" }),
		messageId: uuid().references(() => mcpCloudMessage.id, { onDelete: "set null" }),
		sourceIdentity: text().notNull(),
		claimId: uuid(),
		claimAttemptId: uuid(),
		fence: integer().default(0).notNull(),
		leaseExpiresAt: timestamp({ withTimezone: true }),
		state: text()
			.$type<"pending" | "processing" | "completed" | "refused" | "partial">()
			.default("pending")
			.notNull(),
		outcome: jsonb().$type<{
			actions: { action_id: string; state: string }[];
			result: "completed" | "refused" | "partial";
			report_only: boolean;
			reason?: "source_expired";
		}>(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	},
	(t) => [unique("mcp_cloud_processing_unit").on(t.bindingId, t.policyId, t.sourceIdentity)],
);

export const mcpCloudAction = pgTable(
	"mcp_cloud_action",
	{
		id: uuid().defaultRandom().primaryKey(),
		bindingId: uuid()
			.notNull()
			.references(() => mcpChatBinding.id, { onDelete: "cascade" }),
		profileId: uuid().notNull(),
		runtimeId: uuid().notNull(),
		unitId: uuid().references(() => mcpCloudProcessing.id, { onDelete: "cascade" }),
		slotId: uuid(),
		chatId: uuid(),
		peerId: uuid(),
		contentDigest: text().notNull(),
		requestId: uuid().defaultRandom().notNull().unique(),
		revision: integer().default(1).notNull(),
		state: text()
			.$type<"prepared" | "dispatched" | "committed" | "rejected_no_write" | "abandoned">()
			.default("prepared")
			.notNull(),
		attemptId: uuid(),
		admissionFence: integer(),
		appendStartedAt: timestamp({ withTimezone: true }),
		appendSource: jsonb().$type<{ streamId: string; generation: string; position: string }>(),
		outcome: jsonb().$type<
			| { reason: string; admission_closed?: boolean }
			| {
					chat_id: string;
					request_id: string;
					stream_id: string;
					generation: string;
					position: string;
					next_position: string;
			  }
		>(),
		preparatoryEffects: jsonb()
			.$type<
				{
					kind: "conversation_create_admitted" | "writer_admitted" | "conversation_created";
					chat_id: string | null;
					peer_id?: string | null;
					state?: "admitted";
				}[]
			>()
			.default([])
			.notNull(),
		outcomeObservedAt: timestamp({ withTimezone: true }),
		reconciledAt: timestamp({ withTimezone: true }),
		predecessorId: uuid().unique(),
		transitionId: uuid(),
		successorId: uuid(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("mcp_cloud_action_slot")
			.on(t.unitId, t.slotId)
			.where(sql`${t.unitId} is not null`),
		check(
			"mcp_cloud_action_kind",
			sql`(${t.unitId} is null and ${t.slotId} is null) or (${t.unitId} is not null and ${t.slotId} is not null)`,
		),
	],
);

export const mcpCloudClaimRenewal = pgTable("mcp_cloud_claim_renewal", {
	id: uuid().primaryKey(),
	unitId: uuid()
		.notNull()
		.references(() => mcpCloudProcessing.id, { onDelete: "cascade" }),
	claimId: uuid().notNull(),
	fence: integer().notNull(),
	leaseExpiresAt: timestamp({ withTimezone: true }).notNull(),
});

/** Separate webhook receipt from native inbox ownership and acknowledgments. */
export const mcpEventSubscription = pgTable(
	"mcp_event_subscription",
	{
		id: text().primaryKey(),
		grantId: uuid()
			.notNull()
			.references(() => mcpAgentGrant.id, { onDelete: "cascade" }),
		ruleId: uuid().references(() => eventSubscription.id, { onDelete: "cascade" }),
		policyId: uuid().references(() => mcpCloudPolicy.id, { onDelete: "cascade" }),
		bindingId: uuid().references(() => mcpChatBinding.id, { onDelete: "cascade" }),
		scopeCeiling: text().array().notNull(),
		callbackUrl: text().notNull(),
		secret: text().notNull(),
		previousSecret: text(),
		previousSecretExpiresAt: timestamp({ withTimezone: true }),
		verifiedUntil: timestamp({ withTimezone: true }).notNull(),
		startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		expiresAt: timestamp({ withTimezone: true }).notNull(),
		pausedAt: timestamp({ withTimezone: true }),
	},
	(table) => [
		index("mcp_event_subscription_grant_idx").on(table.grantId),
		index("mcp_event_subscription_rule_idx").on(table.ruleId),
		index("mcp_event_subscription_expires_idx").on(table.expiresAt),
		check(
			"mcp_event_subscription_source",
			sql`(${table.ruleId} is not null and ${table.policyId} is null) or (${table.ruleId} is null and ${table.policyId} is not null)`,
		),
	],
);

/** Exact serialized advisory and stable ID survive process restarts and uncertain responses. */
export const mcpEventDelivery = pgTable(
	"mcp_event_delivery",
	{
		id: text().primaryKey(),
		subscriptionId: text()
			.notNull()
			.references(() => mcpEventSubscription.id, { onDelete: "cascade" }),
		deliveryId: uuid().references(() => eventDelivery.id, { onDelete: "cascade" }),
		unitId: uuid().references(() => mcpCloudProcessing.id, { onDelete: "cascade" }),
		journalPosition: integer(),
		body: text().notNull(),
		status: text().$type<"pending" | "delivered" | "failed" | "retired">().default("pending").notNull(),
		attempts: integer().default(0).notNull(),
		nextAttemptAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		completedAt: timestamp({ withTimezone: true }),
		lastStatus: integer(),
		leaseToken: uuid(),
		leaseExpiresAt: timestamp({ withTimezone: true }),
	},
	(table) => [
		unique("mcp_event_delivery_identity_uidx").on(table.subscriptionId, table.deliveryId),
		index("mcp_event_delivery_due_idx").on(table.status, table.nextAttemptAt),
		index("mcp_event_delivery_delivery_idx").on(table.deliveryId),
		unique("mcp_event_delivery_message_unit").on(table.subscriptionId, table.unitId),
		check(
			"mcp_event_delivery_source",
			sql`(${table.deliveryId} is not null and ${table.unitId} is null) or (${table.deliveryId} is null and ${table.unitId} is not null)`,
		),
	],
);
