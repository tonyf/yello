import { db } from "@server/db";
import { eventDelivery, eventPublication } from "@server/db/schema";
import type { AgentAuthType } from "@server/features/auth/middleware";
import { InboxRecord } from "@server/protocol/events";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { EventError } from "./inbox";
import { currentSubscription, lockPublicationAgent } from "./publication";

/** Read only this actor's delivered record under the original rule and current event authority. */
export function readDeliveredEvent(auth: AgentAuthType, deliveryId: string) {
	return db.transaction(async (tx) => {
		const [source] = await tx
			.select({ delivery: eventDelivery, publication: eventPublication })
			.from(eventDelivery)
			.innerJoin(eventPublication, eq(eventPublication.id, eventDelivery.publicationId))
			.where(
				and(
					eq(eventDelivery.id, deliveryId),
					eq(eventDelivery.agentId, auth.agent.id),
					eq(eventDelivery.userId, auth.user.id),
					isNotNull(eventDelivery.position),
					gt(eventPublication.expiresAt, new Date()),
				),
			);

		if (!source) throw new EventError("event_not_found", 404);
		await lockPublicationAgent(tx, auth.user.id, auth.agent.id, source.publication.routing);

		// Retention locks the publication before cascading into delivery rows. Keep that order.
		const [publication] = await tx
			.select()
			.from(eventPublication)
			.where(eq(eventPublication.id, source.publication.id))
			.for("share");

		const [delivery] = await tx
			.select()
			.from(eventDelivery)
			.where(eq(eventDelivery.id, source.delivery.id))
			.for("share");

		const decision = publication?.routing.find(
			(entry) =>
				entry.agentId === auth.agent.id &&
				entry.runtimeId === auth.agentSession.agent.id &&
				entry.subscriptionId === delivery?.subscriptionId &&
				entry.outcome === "matches",
		);

		if (
			!publication ||
			!delivery ||
			delivery.position === null ||
			!decision ||
			!(await currentSubscription(tx, auth.user.id, decision, true)) ||
			publication.expiresAt <= new Date()
		)
			throw new EventError("event_not_found", 404);

		return InboxRecord.parse(delivery.record);
	});
}
