import { sql } from "drizzle-orm";
import { bigint, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentProfile, user } from "./auth";

export const eventSubscription = pgTable(
	"event_subscription",
	{
		id: uuid().defaultRandom().primaryKey(),
		agentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		type: text().notNull(),
		key: text(),
		instruction: text(),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// Subscribing twice with the same rule returns the existing subscription. Neither a key nor an
		// instruction can be empty, so coalescing to '' is unambiguous; hashing keeps long instructions indexable.
		uniqueIndex("event_subscription_rule_uidx").on(
			table.agentId,
			table.type,
			sql`coalesce(${table.key}, '')`,
			sql`md5(coalesce(${table.instruction}, ''))`,
		),
		index("event_subscription_type_idx").on(table.type),
	],
);

/** One inbox per subscribed agent. The generation names the S2 stream; the ack cursor lives here. */
export const agentEventInbox = pgTable("agent_event_inbox", {
	agentId: uuid()
		.primaryKey()
		.references(() => agentProfile.id, { onDelete: "cascade" }),
	generation: uuid().notNull(),
	ackPosition: bigint({ mode: "number" }).default(0).notNull(),
	ownerId: uuid(),
	context: text(),
	fencingToken: uuid(),
	/** The owner renews this while it runs; after it lapses, another session may claim the inbox. */
	leaseExpiresAt: timestamp({ withTimezone: true }),
});

/** Publish idempotency: one delivery per owner, event, and agent. A null position is an append in doubt. */
export const eventDelivery = pgTable(
	"event_delivery",
	{
		id: uuid().defaultRandom().primaryKey(),
		userId: uuid()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		eventType: text().notNull(),
		eventId: text().notNull(),
		agentId: uuid()
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		subscriptionId: uuid().notNull(),
		generation: uuid(),
		position: bigint({ mode: "number" }),
		createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		unique("event_delivery_event_agent_uidx").on(table.userId, table.eventType, table.eventId, table.agentId),
		index("event_delivery_agentId_idx").on(table.agentId),
	],
);
