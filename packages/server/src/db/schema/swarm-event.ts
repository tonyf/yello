import { bigint, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { conversationSource } from "./conversation-source";

/** Immutable delivery history committed in the same transaction as the board mutation. */
export const swarmEvent = pgTable(
	"swarm_event",
	{
		sourceId: uuid()
			.notNull()
			.references(() => conversationSource.id, { onDelete: "cascade" }),
		seqNum: bigint({ mode: "bigint" }).notNull(),
		eventId: uuid().notNull(),
		body: text().notNull(),
		createdAt: timestamp().notNull().defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.sourceId, t.seqNum] }),
		uniqueIndex("swarm_event_operation_uidx").on(t.sourceId, t.eventId),
	],
);
