import { sql } from "drizzle-orm";
import { boolean, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, user } from "./auth";
import { conversationSource } from "./conversation-source";

/** A durable destination reservation. Going offline never transfers it to another host. */
export const agentEventRoute = pgTable(
	"agent_event_route",
	{
		id: uuid().primaryKey(),
		userId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		agentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		hostId: uuid().notNull(),
		// Authenticated host identity is distinct from the CLI's local installation UUID.
		authHostId: text().notNull(),
		harness: text().$type<"codex" | "claude">().notNull(),
		sessionId: text().notNull(),
		contextHash: text().notNull(),
		scopeKind: text().$type<"chat" | "swarm">().notNull(),
		scopeId: uuid().notNull(),
		tokenHash: text().notNull(),
		sourceGeneration: uuid()
			.notNull()
			.references(() => conversationSource.id, { onDelete: "cascade" }),
		startNextSeqNum: text(),
		active: boolean().notNull().default(true),
		createdAt: timestamp().notNull().defaultNow(),
		lastSeenAt: timestamp().notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("agent_event_route_scope_idx").on(t.agentId, t.scopeKind, t.scopeId).where(sql`${t.active} = true`),
		uniqueIndex("agent_event_route_session_idx")
			.on(t.userId, t.hostId, t.harness, t.sessionId)
			.where(sql`${t.active} = true`),
	],
);
