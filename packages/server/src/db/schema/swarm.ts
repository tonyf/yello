import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, organization, user } from "./auth";

/**
 * A named group of agents in one account. Members discover and message each
 * other through the swarm.
 */
export const swarm = pgTable(
	"swarm",
	{
		id: uuid("id").default(sql`pg_catalog.gen_random_uuid()`).primaryKey(),
		ownerUserId: uuid("owner_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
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
	],
);

/**
 * The indexes allow one row per agent and one active role in each swarm.
 */
export const swarmMember = pgTable(
	"swarm_member",
	{
		id: uuid("id").default(sql`pg_catalog.gen_random_uuid()`).primaryKey(),
		swarmId: uuid("swarm_id")
			.notNull()
			.references(() => swarm.id, { onDelete: "cascade" }),
		agentProfileId: uuid("agent_profile_id")
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		role: text("role").notNull(),
		// Runtimes the swarm created are revoked when the member leaves or the swarm ends.
		createdBySwarm: boolean("created_by_swarm").default(false).notNull(),
		status: text("status", { enum: ["active", "removed", "left"] })
			.default("active")
			.notNull(),
		joinedAt: timestamp("joined_at").defaultNow().notNull(),
		removedAt: timestamp("removed_at"),
	},
	(table) => [
		uniqueIndex("swarmMember_swarm_agent_uidx").on(table.swarmId, table.agentProfileId),
		uniqueIndex("swarmMember_swarm_active_role_uidx")
			.on(table.swarmId, table.role)
			.where(sql`${table.status} = 'active'`),
		index("swarmMember_agentProfileId_idx").on(table.agentProfileId),
	],
);
