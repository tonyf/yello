import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agentAuth, agentHost, agentProfile, session, user } from "./auth";
import { eventDelivery, eventSubscription } from "./events";
import { oauthClient } from "./oauth";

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
		profileId: uuid("profile_id")
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		runtimeId: uuid("runtime_id")
			.notNull()
			.references(() => agentAuth.id, { onDelete: "cascade" }),
		approvedScopes: text("approved_scopes").array().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
	},
	(table) => [index("mcp_agent_grant_principal_idx").on(table.userId, table.clientId, table.sessionId)],
);

/** Separate webhook receipt from native inbox ownership and acknowledgments. */
export const mcpEventSubscription = pgTable(
	"mcp_event_subscription",
	{
		id: text().primaryKey(),
		grantId: uuid()
			.notNull()
			.references(() => mcpAgentGrant.id, { onDelete: "cascade" }),
		ruleId: uuid()
			.notNull()
			.references(() => eventSubscription.id, { onDelete: "cascade" }),
		scopeCeiling: text().array().notNull(),
		callbackUrl: text().notNull(),
		secret: text().notNull(),
		previousSecret: text(),
		previousSecretExpiresAt: timestamp({ withTimezone: true }),
		verifiedUntil: timestamp({ withTimezone: true }).notNull(),
		startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
		expiresAt: timestamp({ withTimezone: true }).notNull(),
	},
	(table) => [
		index("mcp_event_subscription_grant_idx").on(table.grantId),
		index("mcp_event_subscription_rule_idx").on(table.ruleId),
		index("mcp_event_subscription_expires_idx").on(table.expiresAt),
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
		deliveryId: uuid()
			.notNull()
			.references(() => eventDelivery.id, { onDelete: "cascade" }),
		body: text().notNull(),
		status: text().$type<"pending" | "delivered" | "failed">().default("pending").notNull(),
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
	],
);
