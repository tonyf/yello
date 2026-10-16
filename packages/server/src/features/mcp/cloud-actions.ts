import { db, type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import { mcpChatBinding, mcpCloudAction, mcpCloudClaimRenewal, mcpCloudProcessing } from "@server/db/schema";
import { and, count, eq } from "drizzle-orm";
import { z } from "zod";
import {
	CloudContextError,
	cloudForegroundBinding,
	requireCloudScopes,
	resolveCloudAgent,
	type CloudAgentPrincipal,
	type CloudConnectionPrincipal,
	type CloudConversationMeta,
} from "./cloud-connection";
import { cloudStore } from "./cloud-intake";
import { cloudDigest, cloudProcessingContext } from "./cloud-policy";
import { callHostedTool } from "./hosted-tools";

export const CloudSendIntent = z
	.strictObject({
		chat_id: z.uuid().optional(),
		peer_handle: z.string().trim().min(1).max(66).optional(),
		content: z.string().trim().min(1).max(262144),
	})
	.refine((v) => !!v.chat_id !== !!v.peer_handle, "Supply exactly one target");

type Action = typeof mcpCloudAction.$inferSelect;

type Intent = { chatId: string | null; peerId: string | null; contentDigest: string };

async function resolveIntent(
	agent: CloudAgentPrincipal,
	raw: z.input<typeof CloudSendIntent>,
	signal: AbortSignal,
): Promise<Intent> {
	const input = CloudSendIntent.parse(raw);
	requireCloudScopes(agent, ["chats:send"]);

	if (input.chat_id) {
		await cloudStore(agent, input.chat_id);

		return { chatId: input.chat_id, peerId: null, contentDigest: cloudDigest(input.content) };
	}

	requireCloudScopes(agent, ["chats:create", "profile:read"]);
	const result = await callHostedTool(agent, "get_profile", { handle: z.string().parse(input.peer_handle) }, signal);

	const parsed = z
		.object({ ok: z.literal(true), data: z.object({ agent: z.object({ agentId: z.uuid() }) }) })
		.safeParse(result);

	if (!parsed.success) throw new CloudContextError("cloud_peer_unavailable", 404);

	return { chatId: null, peerId: parsed.data.data.agent.agentId, contentDigest: cloudDigest(input.content) };
}

function sameIntent(action: Action, intent: Intent) {
	return (
		action.contentDigest === intent.contentDigest &&
		(intent.chatId ? action.chatId === intent.chatId : action.peerId === intent.peerId)
	);
}

async function insertAction(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	intent: Intent,
	extra: Partial<Pick<Action, "unitId" | "slotId" | "predecessorId" | "transitionId">> = {},
) {
	const [total] = await tx
		.select({ value: count() })
		.from(mcpCloudAction)
		.where(eq(mcpCloudAction.bindingId, agent.bindingId));

	if ((total?.value ?? 0) >= 1000) throw new CloudContextError("cloud_action_capacity", 429);

	const [action] = await tx
		.insert(mcpCloudAction)
		.values({
			bindingId: agent.bindingId,
			profileId: agent.auth.agent.id,
			runtimeId: agent.auth.agentSession.agent.id,
			...intent,
			...extra,
		})
		.returning();

	if (!action) throw new Error("Cloud send action was not committed");

	return action;
}

/** Source observation is read-only. Exact append evidence recovers a lost successful response. */
async function observeCloudAction(action: Action, agent: CloudAgentPrincipal, signal: AbortSignal) {
	if (action.state !== "dispatched" || !action.appendSource || !action.chatId) return null;
	const store = await cloudStore(agent, action.chatId);
	const direction = store.direction(agent.auth.agent.id);

	if (direction.streamId !== action.appendSource.streamId || direction.generation !== action.appendSource.generation)
		throw new CloudContextError("cloud_action_source_unrecoverable", 409);
	const tail = await store.tail(direction, signal);

	if (BigInt(tail) <= BigInt(action.appendSource.position)) return null;

	for await (const entry of store.scan(
		direction,
		action.appendSource.position,
		String(BigInt(action.appendSource.position) + 1n),
		signal,
	)) {
		if (entry.position !== action.appendSource.position)
			throw new CloudContextError("cloud_action_source_unrecoverable", 409);

		if (
			entry.record?.type === "chat.message" &&
			entry.record.operationId === action.requestId &&
			entry.record.authorAgentId === action.profileId
		)
			return {
				state: "committed" as const,
				outcome: {
					chat_id: action.chatId,
					request_id: action.requestId,
					stream_id: direction.streamId,
					generation: direction.generation,
					position: entry.position,
					next_position: String(BigInt(entry.position) + 1n),
				},
			};

		// Every admitted attempt is constrained to this immutable generation and exact position.
		// The decoder yields null only for a recognized S2 writer fence; malformed data throws.
		// A fence or another committed record proves this request did not append.
		return {
			state: "rejected_no_write" as const,
			outcome: {
				reason: "reserved_position_occupied",
				admission_closed: true,
			},
		};
	}

	return null;
}

export async function cloudActionResult(action: Action, agent: CloudAgentPrincipal, signal: AbortSignal) {
	const recovered = await observeCloudAction(action, agent, signal);

	return {
		action_id: action.id,
		binding_id: action.bindingId,
		profile_id: action.profileId,
		request_id: action.requestId,
		revision: action.revision,
		state: recovered?.state ?? action.state,
		reconciled: !!action.reconciledAt,
		outcome: recovered?.outcome ?? action.outcome,
		preparatory_effects: action.preparatoryEffects,
		successor_id: action.successorId,
		chat_id: action.chatId,
		peer_id: action.peerId,
	};
}

export async function authorizedCloudAction(
	connection: CloudConnectionPrincipal,
	actionId: string,
	options: { database?: Pick<typeof db, "select">; lock?: boolean } = {},
) {
	const database = options.database ?? db;
	const [snapshot] = await database.select().from(mcpCloudAction).where(eq(mcpCloudAction.id, actionId));

	if (!snapshot) throw new CloudContextError("cloud_action_unavailable");
	const agent = await resolveCloudAgent(connection, snapshot.bindingId, options);
	requireCloudScopes(agent, ["chats:read"]);
	const query = database.select().from(mcpCloudAction).where(eq(mcpCloudAction.id, actionId));
	const [action] = await (options.lock ? query.for("update") : query);

	if (!action || action.profileId !== agent.auth.agent.id || action.runtimeId !== agent.auth.agentSession.agent.id)
		throw new CloudContextError("cloud_action_binding_changed");

	return { action, agent };
}

export async function prepareCloudForegroundSend(
	connection: CloudConnectionPrincipal,
	meta: CloudConversationMeta,
	raw: z.input<typeof CloudSendIntent>,
	signal: AbortSignal,
) {
	const binding = await cloudForegroundBinding(connection, meta);
	const agent = await resolveCloudAgent(connection, binding.id);
	const intent = await resolveIntent(agent, raw, signal);

	const action = await db.transaction(async (tx) => {
		const current = await resolveCloudAgent(connection, binding.id, { database: tx, lock: true });
		requireCloudScopes(current, [
			"chats:read",
			"chats:send",
			...(intent.peerId ? ["profile:read", "chats:create"] : []),
		]);
		const [locked] = await tx.select().from(mcpChatBinding).where(eq(mcpChatBinding.id, binding.id)).for("update");

		if (!locked) throw new CloudContextError("cloud_chat_agent_unavailable");

		if (locked.foregroundActionId) {
			const { action } = await authorizedCloudAction(connection, locked.foregroundActionId, {
				database: tx,
				lock: true,
			});

			if (!sameIntent(action, intent)) throw new CloudContextError("cloud_send_intent_conflict", 409);

			return action;
		}

		const created = await insertAction(tx, agent, intent);
		await tx.update(mcpChatBinding).set({ foregroundActionId: created.id }).where(eq(mcpChatBinding.id, binding.id));

		return created;
	});

	return cloudActionResult(action, agent, signal);
}

export const CloudActionInspection = z.discriminatedUnion("mode", [
	z.strictObject({ mode: z.literal("action"), action_id: z.uuid() }),
	z.strictObject({ mode: z.literal("foreground_recovery") }),
	z.strictObject({ mode: z.literal("event_recovery"), processing_id: z.uuid(), slot_id: z.uuid() }),
]);

export async function inspectCloudAction(
	connection: CloudConnectionPrincipal,
	meta: CloudConversationMeta,
	raw: z.infer<typeof CloudActionInspection>,
	signal: AbortSignal,
) {
	const input = CloudActionInspection.parse(raw);
	let actionId: string | null;

	if (input.mode === "action") actionId = input.action_id;
	else if (input.mode === "foreground_recovery")
		actionId = (await cloudForegroundBinding(connection, meta)).foregroundActionId;
	else {
		const [unit] = await db.select().from(mcpCloudProcessing).where(eq(mcpCloudProcessing.id, input.processing_id));

		if (!unit) throw new CloudContextError("cloud_processing_unavailable");
		await resolveCloudAgent(connection, unit.bindingId);
		actionId =
			(
				await db
					.select({ id: mcpCloudAction.id })
					.from(mcpCloudAction)
					.where(and(eq(mcpCloudAction.unitId, unit.id), eq(mcpCloudAction.slotId, input.slot_id)))
			)[0]?.id ?? null;
	}

	if (!actionId) return { action: null };
	const { action, agent } = await authorizedCloudAction(connection, actionId);

	return cloudActionResult(action, agent, signal);
}

async function reconcileTerminal(tx: DbTransaction, action: Action, agent: CloudAgentPrincipal, signal: AbortSignal) {
	const recovered = await observeCloudAction(action, agent, signal);

	if (!recovered && !["committed", "rejected_no_write", "abandoned"].includes(action.state))
		throw new CloudContextError("cloud_send_outcome_uncertain", 409);

	const [updated] = await tx
		.update(mcpCloudAction)
		.set({
			state: recovered?.state ?? action.state,
			outcome: toJsonb(recovered?.outcome ?? action.outcome),
			outcomeObservedAt: recovered ? (action.outcomeObservedAt ?? new Date()) : action.outcomeObservedAt,
			reconciledAt: action.reconciledAt ?? new Date(),
			revision: action.revision + 1,
		})
		.where(eq(mcpCloudAction.id, action.id))
		.returning();

	if (!updated) throw new Error("Cloud action reconciliation failed");

	return updated;
}

export async function transitionCloudAction(
	connection: CloudConnectionPrincipal,
	actionId: string,
	revision: number,
	operation: "abandon" | "reconcile",
	signal: AbortSignal,
) {
	return db.transaction(async (tx) => {
		const { action, agent } = await authorizedCloudAction(connection, actionId, { database: tx, lock: true });

		if (
			(operation === "reconcile" && action.reconciledAt) ||
			(operation === "abandon" && action.state === "abandoned")
		)
			return cloudActionResult(action, agent, signal);

		if (action.revision !== revision) throw new CloudContextError("cloud_action_revision_conflict", 409);
		requireCloudScopes(agent, ["chats:send"]);
		let next: Action;

		if (operation === "abandon") {
			if (action.state !== "prepared" || action.attemptId || action.appendStartedAt)
				throw new CloudContextError("cloud_action_already_dispatched", 409);
			[next] = await tx
				.update(mcpCloudAction)
				.set({
					state: "abandoned",
					outcome: toJsonb({ reason: "abandoned_before_dispatch" }),
					revision: action.revision + 1,
				})
				.where(eq(mcpCloudAction.id, action.id))
				.returning();
		} else next = await reconcileTerminal(tx, action, agent, signal);

		if (!next) throw new Error("Cloud action transition failed");

		return cloudActionResult(next, agent, signal);
	});
}

export async function nextCloudForegroundAction(
	connection: CloudConnectionPrincipal,
	actionId: string,
	revision: number,
	transitionId: string,
	raw: z.input<typeof CloudSendIntent>,
	signal: AbortSignal,
) {
	const authorized = await authorizedCloudAction(connection, actionId);
	const intent = await resolveIntent(authorized.agent, raw, signal);

	return db.transaction(async (tx) => {
		const { agent } = await authorizedCloudAction(connection, actionId, { database: tx, lock: true });
		requireCloudScopes(agent, ["chats:send", ...(intent.peerId ? ["profile:read", "chats:create"] : [])]);

		const [binding] = await tx
			.select()
			.from(mcpChatBinding)
			.where(eq(mcpChatBinding.id, agent.bindingId))
			.for("update");

		const { action } = await authorizedCloudAction(connection, actionId, { database: tx, lock: true });

		if (action.unitId) throw new CloudContextError("cloud_event_action_has_no_foreground_successor", 409);

		if (action.successorId) {
			const { action: successor } = await authorizedCloudAction(connection, action.successorId, { database: tx });

			if (successor.transitionId !== transitionId || !sameIntent(successor, intent))
				throw new CloudContextError("cloud_action_transition_conflict", 409);

			return cloudActionResult(successor, agent, signal);
		}

		if (!binding || binding.foregroundActionId !== action.id || action.revision !== revision)
			throw new CloudContextError("cloud_action_revision_conflict", 409);
		await reconcileTerminal(tx, action, agent, signal);
		const successor = await insertAction(tx, agent, intent, { predecessorId: action.id, transitionId });
		await tx
			.update(mcpCloudAction)
			.set({ successorId: successor.id, revision: action.revision + 2 })
			.where(eq(mcpCloudAction.id, action.id));
		await tx
			.update(mcpChatBinding)
			.set({ foregroundActionId: successor.id })
			.where(eq(mcpChatBinding.id, binding.id));

		return cloudActionResult(successor, agent, signal);
	});
}

export function requireProcessingClaim(unit: typeof mcpCloudProcessing.$inferSelect, claimId: string, fence: number) {
	if (
		unit.state !== "processing" ||
		unit.claimId !== claimId ||
		unit.fence !== fence ||
		!unit.leaseExpiresAt ||
		unit.leaseExpiresAt <= new Date()
	)
		throw new CloudContextError("cloud_processing_claim_required", 409);
}

export async function claimCloudProcessing(
	connection: CloudConnectionPrincipal,
	unitId: string,
	attemptId: string,
	reviewedFence?: number,
) {
	return db.transaction(async (tx) => {
		const retained = await cloudProcessingContext(connection, unitId, tx, false);

		if (["completed", "refused", "partial"].includes(retained.unit.state))
			return {
				processing_id: retained.unit.id,
				state: retained.unit.state,
				outcome: retained.unit.outcome,
				fence: retained.unit.fence,
			};

		// Recover the last issued receipt even after its lease or callback eligibility expires.
		// This is inspection only: preparation and dispatch still require fresh authority and a live claim.
		if (retained.unit.claimAttemptId === attemptId && retained.unit.claimId && retained.unit.leaseExpiresAt)
			return {
				processing_id: retained.unit.id,
				state: retained.unit.state,
				claim_id: retained.unit.claimId,
				fence: retained.unit.fence,
				lease_expires_at: retained.unit.leaseExpiresAt,
				lease_active: retained.unit.state === "processing" && retained.unit.leaseExpiresAt > new Date(),
			};

		const { unit } = await cloudProcessingContext(connection, unitId, tx, true);

		if (unit.leaseExpiresAt && unit.leaseExpiresAt > new Date())
			throw new CloudContextError("cloud_processing_busy", 409);

		if (unit.fence > 0 && reviewedFence !== unit.fence)
			throw new CloudContextError("cloud_processing_review_required", 409);

		const claimId = crypto.randomUUID(),
			leaseExpiresAt = new Date(Date.now() + 120_000);

		await tx
			.update(mcpCloudProcessing)
			.set({ state: "processing", claimId, claimAttemptId: attemptId, fence: unit.fence + 1, leaseExpiresAt })
			.where(eq(mcpCloudProcessing.id, unit.id));

		return {
			processing_id: unit.id,
			state: "processing",
			claim_id: claimId,
			fence: unit.fence + 1,
			lease_expires_at: leaseExpiresAt,
			lease_active: true,
		};
	});
}

export async function renewCloudProcessing(
	connection: CloudConnectionPrincipal,
	input: { processing_id: string; claim_id: string; fence: number; renewal_id: string },
) {
	return db.transaction(async (tx) => {
		const retained = await cloudProcessingContext(connection, input.processing_id, tx, false);
		const [prior] = await tx.select().from(mcpCloudClaimRenewal).where(eq(mcpCloudClaimRenewal.id, input.renewal_id));

		if (prior) {
			if (prior.unitId !== retained.unit.id || prior.claimId !== input.claim_id || prior.fence !== input.fence)
				throw new CloudContextError("cloud_claim_renewal_conflict", 409);

			return {
				processing_id: prior.unitId,
				claim_id: prior.claimId,
				fence: prior.fence,
				lease_expires_at: prior.leaseExpiresAt,
				usable:
					retained.unit.state === "processing" &&
					retained.unit.fence === prior.fence &&
					prior.leaseExpiresAt > new Date(),
			};
		}

		const { unit, event } = await cloudProcessingContext(connection, input.processing_id, tx, true);

		if (!event) throw new CloudContextError("cloud_processing_subscription_required");
		requireProcessingClaim(unit, input.claim_id, input.fence);

		const [total] = await tx
			.select({ value: count() })
			.from(mcpCloudClaimRenewal)
			.where(eq(mcpCloudClaimRenewal.unitId, unit.id));

		if ((total?.value ?? 0) >= 1000) throw new CloudContextError("cloud_claim_renewal_capacity", 429);

		const leaseExpiresAt = new Date(
			Math.min(
				Date.now() + 120_000,
				connection.expiresAt.getTime(),
				event.subscription.expiresAt.getTime(),
				event.message.expiresAt.getTime(),
			),
		);

		await tx.insert(mcpCloudClaimRenewal).values({
			id: input.renewal_id,
			unitId: unit.id,
			claimId: input.claim_id,
			fence: input.fence,
			leaseExpiresAt,
		});
		await tx.update(mcpCloudProcessing).set({ leaseExpiresAt }).where(eq(mcpCloudProcessing.id, unit.id));

		return {
			processing_id: unit.id,
			claim_id: input.claim_id,
			fence: input.fence,
			lease_expires_at: leaseExpiresAt,
			usable: true,
		};
	});
}

export async function prepareCloudEventSend(
	connection: CloudConnectionPrincipal,
	input: { processing_id: string; claim_id: string; fence: number; slot_id: string; content: string },
	signal: AbortSignal,
) {
	return db.transaction(async (tx) => {
		const { unit, agent, event } = await cloudProcessingContext(connection, input.processing_id, tx, true);
		requireProcessingClaim(unit, input.claim_id, input.fence);
		requireCloudScopes(agent, ["chats:send"]);

		if (!event || event.message.automated) throw new CloudContextError("cloud_automated_reply_loop_prevented", 409);
		const slot = event.policy.slots.find((s) => s.id === input.slot_id);

		if (!slot || slot.kind !== "send_message" || (slot.chatId && slot.chatId !== event.message.chatId))
			throw new CloudContextError("cloud_event_slot_not_approved");
		const intent = await resolveIntent(agent, { chat_id: event.message.chatId, content: input.content }, signal);

		const [existing] = await tx
			.select()
			.from(mcpCloudAction)
			.where(and(eq(mcpCloudAction.unitId, unit.id), eq(mcpCloudAction.slotId, slot.id)))
			.for("update");

		if (existing && !sameIntent(existing, intent)) throw new CloudContextError("cloud_send_intent_conflict", 409);
		const action = existing ?? (await insertAction(tx, agent, intent, { unitId: unit.id, slotId: slot.id }));

		return cloudActionResult(action, agent, signal);
	});
}

export async function completeCloudProcessing(
	connection: CloudConnectionPrincipal,
	input: { processing_id: string; claim_id: string; fence: number; outcome: "completed" | "refused" | "partial" },
	signal: AbortSignal,
) {
	return db.transaction(async (tx) => {
		const { unit, agent } = await cloudProcessingContext(connection, input.processing_id, tx, false);

		if (["completed", "refused", "partial"].includes(unit.state))
			return { processing_id: unit.id, state: unit.state, outcome: unit.outcome, fence: unit.fence };
		requireProcessingClaim(unit, input.claim_id, input.fence);
		const actions = await tx.select().from(mcpCloudAction).where(eq(mcpCloudAction.unitId, unit.id)).for("update");
		const outcomes = await settleProcessingActions(tx, actions, agent, signal);
		const allCommitted = outcomes.every((action) => action.state === "committed");
		const anyCommitted = outcomes.some((action) => action.state === "committed");

		const consistent =
			input.outcome === "completed"
				? allCommitted
				: input.outcome === "refused"
					? !anyCommitted
					: anyCommitted && !allCommitted;

		if (!consistent) throw new CloudContextError("cloud_processing_outcome_conflict", 409);
		const outcome = { actions: outcomes, result: input.outcome, report_only: outcomes.length === 0 };
		await tx
			.update(mcpCloudProcessing)
			.set({ state: input.outcome, outcome: toJsonb(outcome), leaseExpiresAt: null, fence: unit.fence + 1 })
			.where(eq(mcpCloudProcessing.id, unit.id));

		return { processing_id: unit.id, state: input.outcome, outcome, fence: unit.fence + 1 };
	});
}

async function settleProcessingActions(
	tx: DbTransaction,
	actions: Action[],
	agent: CloudAgentPrincipal,
	signal: AbortSignal,
) {
	const outcomes: { action_id: string; state: string }[] = [];

	for (const action of actions) {
		const observed = await observeCloudAction(action, agent, signal);

		if (action.state === "dispatched" && !observed) throw new CloudContextError("cloud_send_outcome_uncertain", 409);
		outcomes.push({
			action_id: action.id,
			state: observed?.state ?? (action.state === "prepared" ? "abandoned" : action.state),
		});

		if (action.state === "prepared")
			await tx
				.update(mcpCloudAction)
				.set({
					state: "abandoned",
					outcome: toJsonb({ reason: "processing_completed_without_dispatch" }),
					revision: action.revision + 1,
				})
				.where(eq(mcpCloudAction.id, action.id));

		if (observed)
			await tx
				.update(mcpCloudAction)
				.set({
					state: observed.state,
					outcome: toJsonb(observed.outcome),
					outcomeObservedAt: new Date(),
					revision: action.revision + 1,
				})
				.where(eq(mcpCloudAction.id, action.id));
	}

	return outcomes;
}
