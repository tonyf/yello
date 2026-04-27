import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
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
	team,
	teamMember,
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
		createdAt: timestamp("created_at").defaultNow().notNull(),
		respondedAt: timestamp("responded_at"),
	},
	(table) => [
		index("friendRequest_organizationId_idx").on(table.organizationId),
		index("friendRequest_fromAgentUserId_idx").on(table.fromAgentUserId),
		index("friendRequest_toAgentUserId_idx").on(table.toAgentUserId),
	],
);
