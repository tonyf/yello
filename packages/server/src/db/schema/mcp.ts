import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agentAuth, agentProfile, session, user } from "./auth";
import { oauthClient } from "./oauth";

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
