import { db, type DbTransaction } from "@server/db";
import { eventDelivery, eventDeliveryAttempt } from "@server/db/schema";
import { eq } from "drizzle-orm";
import { EventError } from "./errors";

/** Commit independently before the append transaction; a rollback cannot erase this evidence. */
export async function journalDeliveryAttempt(deliveryId: string) {
	const id = crypto.randomUUID();
	await db.transaction(async (tx) => {
		// A cascade may remove the reservation after it commits. This transaction takes
		// only the delivery lock, so it cannot reverse the authority lock order.
		const [delivery] = await tx
			.select({ id: eventDelivery.id })
			.from(eventDelivery)
			.where(eq(eventDelivery.id, deliveryId))
			.for("key share");

		if (!delivery) throw new EventError("delivery_changed");
		await tx.insert(eventDeliveryAttempt).values({ id, deliveryId });
	});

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
