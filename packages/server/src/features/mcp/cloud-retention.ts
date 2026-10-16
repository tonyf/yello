import { type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import { mcpChatBinding, mcpCloudAction, mcpCloudProcessing } from "@server/db/schema";
import { and, eq, isNull, notExists, sql } from "drizzle-orm";

/** Expiry revokes claims, but never infers that an admitted append did not happen. */
export async function retireExpiredCloudUnits(tx: DbTransaction) {
	const candidates = await tx
		.select({ id: mcpCloudProcessing.id, bindingId: mcpCloudProcessing.bindingId })
		.from(mcpCloudProcessing)
		.where(
			and(
				isNull(mcpCloudProcessing.messageId),
				sql`${mcpCloudProcessing.state} in ('pending','processing')`,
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

		if (!unit || unit.messageId || !["pending", "processing"].includes(unit.state)) continue;
		const actions = await tx.select().from(mcpCloudAction).where(eq(mcpCloudAction.unitId, unit.id)).for("update");

		if (actions.some((action) => action.state === "dispatched")) continue;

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

		await tx
			.update(mcpCloudProcessing)
			.set({
				state: "refused",
				fence: unit.fence + 1,
				leaseExpiresAt: null,
				outcome: toJsonb({
					result: "refused",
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
