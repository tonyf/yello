import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Prevent new purchases once a verified account-closure request starts.
 * Survives deletion so a stale request cannot recreate that billing scope.
 */
export const billingClosure = pgTable("billing_closure", {
	customerId: uuid("customer_id").primaryKey(),
	scopeType: text("scope_type", { enum: ["user", "organization"] }).notNull(),
	requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
	cancellationVerifiedAt: timestamp("cancellation_verified_at", { withTimezone: true }),
});
