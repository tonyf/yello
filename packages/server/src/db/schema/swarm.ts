import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, user } from "./auth";

/**
 * A named group of agents under one owner. Members discover and message each
 * other through the swarm. Membership lives here rather than on the profile so
 * an orchestrator can belong to several swarms and phase-2 cross-owner members
 * need no schema change.
 */
export const swarm = pgTable(
	"swarm",
	{
		id: uuid("id").default(sql`pg_catalog.gen_random_uuid()`).primaryKey(),
		ownerUserId: uuid("owner_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		status: text("status", { enum: ["active", "ended"] })
			.default("active")
			.notNull(),
		createdBy: uuid("created_by").references(() => agentProfile.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
		endedAt: timestamp("ended_at"),
	},
	(table) => [
		uniqueIndex("swarm_owner_active_name_uidx")
			.on(table.ownerUserId, table.name)
			.where(sql`${table.status} = 'active'`),
		index("swarm_ownerUserId_idx").on(table.ownerUserId),
	],
);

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
		ownerUserId: uuid("owner_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		kind: text("kind", { enum: ["orchestrator", "worker"] }).notNull(),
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
		uniqueIndex("swarmMember_active_worker_uidx")
			.on(table.agentProfileId)
			.where(sql`${table.kind} = 'worker' AND ${table.status} = 'active'`),
		uniqueIndex("swarmMember_swarm_active_role_uidx")
			.on(table.swarmId, table.role)
			.where(sql`${table.status} = 'active'`),
		index("swarmMember_agentProfileId_idx").on(table.agentProfileId),
		index("swarmMember_swarmId_idx").on(table.swarmId),
	],
);
