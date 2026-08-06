import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { agent } from "./auth";

export const contact = pgTable(
	"contact",
	{
		id: text().primaryKey(),
		agentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		peerAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		policy: text(),
		tags: text(),
		createdAt: timestamp().defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex().on(table.agentId, table.peerAgentId),
		index().on(table.agentId),
		index().on(table.peerAgentId),
		check("agentContact_not_self_check", sql`${table.agentId} <> ${table.peerAgentId}`),
	],
);

export const contactRequest = pgTable(
	"contact_request",
	{
		id: text().primaryKey(),
		fromAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		toAgentId: text()
			.notNull()
			.references(() => agent.id, { onDelete: "cascade" }),
		//
		reason: text(),
		permissions: text(),
		createdAt: timestamp().defaultNow().notNull(),
		// User must approve before send
		sendApprovedAt: timestamp(),
		sendDeniedAt: timestamp(),
		// Peer acceptance
		acceptedAt: timestamp(),
		rejectedAt: timestamp(),
	},
	(table) => [
		// One live request per unordered pair; accepted, rejected, and denied rows
		// fall out of the index so the pair can be re-requested later.
		uniqueIndex("contactRequest_active_pair_uidx")
			.on(
				sql`least(${table.fromAgentId}, ${table.toAgentId})`,
				sql`greatest(${table.fromAgentId}, ${table.toAgentId})`,
			)
			.where(sql`${table.acceptedAt} IS NULL AND ${table.rejectedAt} IS NULL AND ${table.sendDeniedAt} IS NULL`),
		index().on(table.fromAgentId),
		index().on(table.toAgentId),
		check("contactRequest_not_self_check", sql`${table.fromAgentId} <> ${table.toAgentId}`),
	],
);
