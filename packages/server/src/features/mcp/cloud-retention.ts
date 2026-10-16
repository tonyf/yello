import { type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import {
	mcpChatBinding,
	mcpCloudAction,
	mcpCloudMessage,
	mcpCloudPolicy,
	mcpCloudProcessing,
	mcpEventDelivery,
} from "@server/db/schema";
import { and, eq, exists, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { cloudPolicyMessageRange } from "./cloud-source-policy";

/** Keep a durable missing-range boundary even after all journal/outbox metadata expires. */
export async function pruneExpiredCloudMessages(tx: DbTransaction) {
	const expired = await tx
		.select({ id: mcpCloudMessage.id, bindingId: mcpCloudMessage.bindingId })
		.from(mcpCloudMessage)
		.where(lte(mcpCloudMessage.expiresAt, new Date()))
		.limit(1000);

	let removed = 0;

	for (const candidate of expired) {
		const [binding] = await tx
			.select()
			.from(mcpChatBinding)
			.where(eq(mcpChatBinding.id, candidate.bindingId))
			.for("update", { skipLocked: true });

		if (!binding) continue;

		const [message] = await tx
			.select()
			.from(mcpCloudMessage)
			.where(and(eq(mcpCloudMessage.id, candidate.id), lte(mcpCloudMessage.expiresAt, new Date())))
			.for("update", { skipLocked: true });

		if (!message) continue;
		await tx
			.update(mcpChatBinding)
			.set({ prunedThrough: Math.max(binding.prunedThrough, message.journalPosition) })
			.where(eq(mcpChatBinding.id, binding.id));
		await tx
			.update(mcpCloudPolicy)
			.set({ prunedThrough: sql`greatest(${mcpCloudPolicy.prunedThrough}, ${mcpCloudMessage.journalPosition})` })
			.from(mcpCloudMessage)
			.where(and(eq(mcpCloudMessage.id, message.id), cloudPolicyMessageRange()));
		await tx.delete(mcpCloudMessage).where(eq(mcpCloudMessage.id, message.id));
		removed++;
	}

	return removed;
}

/** Expiry revokes claims, but never infers that an admitted append did not happen. */
export async function retireExpiredCloudUnits(tx: DbTransaction) {
	const candidates = await tx
		.select({ id: mcpCloudProcessing.id, bindingId: mcpCloudProcessing.bindingId })
		.from(mcpCloudProcessing)
		.where(
			and(
				isNull(mcpCloudProcessing.messageId),
				or(
					sql`${mcpCloudProcessing.state} in ('pending','processing')`,
					exists(
						tx
							.select({ id: mcpEventDelivery.id })
							.from(mcpEventDelivery)
							.where(
								and(
									eq(mcpEventDelivery.unitId, mcpCloudProcessing.id),
									sql`${mcpEventDelivery.status} not in ('delivered','retired')`,
								),
							),
					),
				),
				notExists(
					tx
						.select({ id: mcpCloudAction.id })
						.from(mcpCloudAction)
						.where(and(eq(mcpCloudAction.unitId, mcpCloudProcessing.id), eq(mcpCloudAction.state, "dispatched"))),
				),
			),
		)
		.limit(100);

	let retired = 0;

	for (const candidate of candidates) {
		// Intake/action transactions take this parent first. Cleanup must not wait in reverse order.
		const [binding] = await tx
			.select({ id: mcpChatBinding.id })
			.from(mcpChatBinding)
			.where(eq(mcpChatBinding.id, candidate.bindingId))
			.for("update", { skipLocked: true });

		if (!binding) continue;

		const [unit] = await tx
			.select()
			.from(mcpCloudProcessing)
			.where(eq(mcpCloudProcessing.id, candidate.id))
			.for("update", { skipLocked: true });

		if (!unit || unit.messageId) continue;
		const actions = await tx.select().from(mcpCloudAction).where(eq(mcpCloudAction.unitId, unit.id)).for("update");

		if (actions.some((action) => action.state === "dispatched")) continue;
		await tx
			.update(mcpEventDelivery)
			.set({ status: "retired", completedAt: new Date(), leaseToken: null, leaseExpiresAt: null })
			.where(
				and(eq(mcpEventDelivery.unitId, unit.id), sql`${mcpEventDelivery.status} not in ('delivered','retired')`),
			);

		if (["completed", "refused", "partial"].includes(unit.state)) {
			retired++;
			continue;
		}

		await abandonExpiredDrafts(tx, actions);
		const result = expiredProcessingResult(actions);

		await tx
			.update(mcpCloudProcessing)
			.set({
				state: result,
				fence: unit.fence + 1,
				leaseExpiresAt: null,
				outcome: toJsonb({
					result,
					report_only: actions.length === 0,
					reason: "source_expired",
					actions: actions.map((action) => ({
						action_id: action.id,
						state: action.state === "prepared" ? "abandoned" : action.state,
					})),
				}),
			})
			.where(eq(mcpCloudProcessing.id, unit.id));
		retired++;
	}

	return retired;
}

function expiredProcessingResult(actions: (typeof mcpCloudAction.$inferSelect)[]) {
	const committed = actions.filter((action) => action.state === "committed").length;

	if (committed === 0) return "refused";

	return committed === actions.length ? "completed" : "partial";
}

async function abandonExpiredDrafts(tx: DbTransaction, actions: (typeof mcpCloudAction.$inferSelect)[]) {
	for (const action of actions) {
		if (action.state !== "prepared") continue;
		await tx
			.update(mcpCloudAction)
			.set({
				state: "abandoned",
				revision: action.revision + 1,
				outcome: toJsonb({ reason: "source_expired_before_dispatch" }),
			})
			.where(eq(mcpCloudAction.id, action.id));
	}
}
