import { db, type DbTransaction } from "@server/db";
import { eventDeliveryAttempt } from "@server/db/schema";
import { eq } from "drizzle-orm";

/** Commit independently before the append transaction; a rollback cannot erase this evidence. */
export async function journalDeliveryAttempt(deliveryId: string) {
	const id = crypto.randomUUID();
	await db.insert(eventDeliveryAttempt).values({ id, deliveryId });

	return id;
}

/** Call under the delivery's FOR UPDATE lock when deciding whether its body may change. */
export async function hasDeliveryAttempt(tx: DbTransaction, deliveryId: string) {
	const [attempt] = await tx
		.select({ id: eventDeliveryAttempt.id })
		.from(eventDeliveryAttempt)
		.where(eq(eventDeliveryAttempt.deliveryId, deliveryId))
		.limit(1);

	return Boolean(attempt);
}
