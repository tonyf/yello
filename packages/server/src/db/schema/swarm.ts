import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, organization, user } from "./auth";

export const swarm = pgTable(
	"swarm",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		ownerUserId: uuid("owner_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		createdByAgentId: uuid("created_by_agent_id").references(() => agentProfile.id, { onDelete: "set null" }),
		organizationId: uuid("organization_id").references(() => organization.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		visibility: text("visibility", { enum: ["private", "organization", "public"] })
			.default("private")
			.notNull(),
		status: text("status", { enum: ["active", "ended"] })
			.default("active")
			.notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		endedAt: timestamp("ended_at"),
	},
	(table) => [
		uniqueIndex("swarm_owner_active_name_uidx")
			.on(table.ownerUserId, table.name)
			.where(sql`${table.status} = 'active'`),
		// Support owner lists both with and without a status filter.
		index("swarm_owner_created_idx").on(table.ownerUserId, table.createdAt.desc(), table.id.desc()),
		index("swarm_owner_status_created_idx").on(
			table.ownerUserId,
			table.status,
			table.createdAt.desc(),
			table.id.desc(),
		),
	],
);

export const swarmMember = pgTable(
	"swarm_member",
	{
		id: uuid("id")
			.default(sql`pg_catalog.gen_random_uuid()`)
			.primaryKey(),
		swarmId: uuid("swarm_id")
			.notNull()
			.references(() => swarm.id, { onDelete: "cascade" }),
		agentProfileId: uuid("agent_profile_id")
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		status: text("status", { enum: ["active", "removed", "left"] })
			.default("active")
			.notNull(),
		joinedAt: timestamp("joined_at").defaultNow().notNull(),
		removedAt: timestamp("removed_at"),
	},
	(table) => [
		uniqueIndex("swarmMember_swarm_agent_uidx").on(table.swarmId, table.agentProfileId),
		index("swarmMember_agentProfileId_idx").on(table.agentProfileId),
	],
);
