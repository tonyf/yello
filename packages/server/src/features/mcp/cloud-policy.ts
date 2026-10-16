import { createHash } from "node:crypto";
import { db, type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import {
	mcpChatBinding,
	mcpCloudMessage,
	mcpCloudMonitor,
	mcpCloudPolicy,
	mcpCloudProcessing,
	mcpEventDelivery,
	mcpEventSubscription,
} from "@server/db/schema";
import { and, count, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import {
	CloudContextError,
	cloudForegroundBinding,
	requireCloudScopes,
	resolveCloudAgent,
	type CloudConnectionPrincipal,
	type CloudConversationMeta,
} from "./cloud-connection";
import { cloudActivationBoundary, cloudClosingBoundary, resumeCloudSources } from "./cloud-intake";

export const CLOUD_MESSAGE_EVENT = "yello.message.received";

export const CloudEventArguments = z.strictObject({
	binding_id: z.uuid(),
	logical_subscription_id: z.uuid(),
	policy_version_id: z.uuid(),
	chat_id: z.uuid().optional(),
});

export const CloudEventData = z.strictObject({
	delivery_id: z.string().regex(/^evt_[a-f0-9]{64}$/),
	binding_id: z.uuid(),
});

export const CloudPolicyInput = z.strictObject({
	chat_id: z.uuid().optional(),
	instruction: z.string().trim().min(1).max(2000),
	new_monitor: z.boolean().default(false),
	reply_slots: z.number().int().min(0).max(3).default(0),
	predecessor_id: z.uuid().optional(),
	reviewed_revision: z.number().int().positive().optional(),
	transition_id: z.uuid().optional(),
});

export function cloudDigest(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

export function cloudPolicyResult(
	monitor: typeof mcpCloudMonitor.$inferSelect,
	policy: typeof mcpCloudPolicy.$inferSelect,
) {
	return {
		configuration_id: monitor.id,
		revision: monitor.revision,
		successor_id: monitor.successorId,
		binding_id: policy.bindingId,
		event_name: policy.eventName,
		event_arguments: CloudEventArguments.parse({
			binding_id: policy.bindingId,
			logical_subscription_id: policy.logicalSubscriptionId,
			policy_version_id: policy.id,
			chat_id: policy.chatId ?? undefined,
		}),
		slots: policy.slots,
	};
}

/** Lost setup responses recover one durable head. A new monitor needs an inspected unique transition. */
export async function configureCloudPolicy(
	connection: CloudConnectionPrincipal,
	meta: CloudConversationMeta,
	raw: z.input<typeof CloudPolicyInput>,
	signal: AbortSignal,
) {
	const input = CloudPolicyInput.parse(raw);
	const binding = await cloudForegroundBinding(connection, meta);
	const agent = await resolveCloudAgent(connection, binding.id);
	requireCloudScopes(agent, [
		"events:subscribe",
		"yello:events",
		"chats:read",
		...(input.reply_slots ? ["chats:send"] : []),
	]);

	const digest = cloudDigest(
		JSON.stringify([input.chat_id ?? null, input.instruction, input.reply_slots, input.new_monitor]),
	);

	return db.transaction(async (tx) => {
		const currentAgent = await resolveCloudAgent(connection, binding.id, { database: tx, lock: true });
		requireCloudScopes(currentAgent, [
			"events:subscribe",
			"yello:events",
			"chats:read",
			...(input.reply_slots ? ["chats:send"] : []),
		]);
		const [locked] = await tx.select().from(mcpChatBinding).where(eq(mcpChatBinding.id, binding.id)).for("update");

		if (!locked) throw new CloudContextError("cloud_chat_agent_unavailable");
		const existingId = input.predecessor_id ?? locked.monitorHeadId;

		const existing = existingId
			? (
					await tx
						.select()
						.from(mcpCloudMonitor)
						.where(and(eq(mcpCloudMonitor.id, existingId), eq(mcpCloudMonitor.bindingId, binding.id)))
						.for("update")
				)[0]
			: undefined;

		const recovered = await recoverCloudConfiguration(tx, existing, input, digest, binding.id);

		if (recovered) return recovered;

		const [total] = await tx
			.select({ value: count() })
			.from(mcpCloudMonitor)
			.where(eq(mcpCloudMonitor.bindingId, binding.id));

		if ((total?.value ?? 0) >= 100) throw new CloudContextError("cloud_policy_capacity", 429);
		const startPositions = await cloudActivationBoundary(tx, currentAgent, signal, input.chat_id);
		const continuing = existing && !input.new_monitor;

		const endPositions = await cloudPolicyEndBoundary(
			tx,
			currentAgent,
			existing,
			input.new_monitor,
			input.chat_id,
			startPositions,
			signal,
		);

		const monitorId = crypto.randomUUID(),
			policyId = crypto.randomUUID();

		const logicalId = continuing ? existing.logicalId : monitorId;

		const [monitor] = await tx
			.insert(mcpCloudMonitor)
			.values({
				id: monitorId,
				logicalId,
				bindingId: binding.id,
				intentDigest: digest,
				policyId,
				predecessorId: continuing ? existing.id : undefined,
				setupPredecessorId: existing?.id,
				setupRevision: existing?.revision,
				transitionId: input.transition_id,
			})
			.returning();

		const [policy] = await tx
			.insert(mcpCloudPolicy)
			.values({
				id: policyId,
				monitorId,
				logicalSubscriptionId: logicalId,
				bindingId: binding.id,
				eventName: CLOUD_MESSAGE_EVENT,
				instruction: input.instruction,
				chatId: input.chat_id,
				startPositions: toJsonb(startPositions),
				activationPosition: locked.journalPosition,
				slots: toJsonb(
					Array.from({ length: input.reply_slots }, () => ({
						id: crypto.randomUUID(),
						kind: "send_message" as const,
						chatId: input.chat_id ?? null,
					})),
				),
			})
			.returning();

		if (!monitor || !policy) throw new Error("Cloud policy was not committed");
		await resumeCloudSources(tx, binding.id, policy.id, input.chat_id, startPositions);

		if (continuing)
			await tx
				.update(mcpCloudPolicy)
				.set({ endPositions: toJsonb(endPositions) })
				.where(eq(mcpCloudPolicy.id, existing.policyId));

		await consumeCloudSetupReservation(tx, existing, continuing ? monitor.id : null);
		await tx.update(mcpChatBinding).set({ monitorHeadId: monitor.id }).where(eq(mcpChatBinding.id, binding.id));

		return cloudPolicyResult(monitor, policy);
	});
}

/** Closing the old window must use its own filter when the successor changes conversations. */
async function cloudPolicyEndBoundary(
	tx: DbTransaction,
	agent: Awaited<ReturnType<typeof resolveCloudAgent>>,
	previousMonitor: typeof mcpCloudMonitor.$inferSelect | undefined,
	newMonitor: boolean,
	chatId: string | undefined,
	starts: Record<string, string>,
	signal: AbortSignal,
) {
	if (!previousMonitor || newMonitor) return starts;

	const [previous] = await tx
		.select()
		.from(mcpCloudPolicy)
		.where(and(eq(mcpCloudPolicy.id, previousMonitor.policyId), eq(mcpCloudPolicy.bindingId, agent.bindingId)));

	if (!previous) throw new CloudContextError("cloud_policy_unavailable", 409);

	if (previous.chatId === (chatId ?? null)) return starts;

	return cloudClosingBoundary(tx, agent, signal, previous.chatId ?? undefined, starts);
}

async function consumeCloudSetupReservation(
	tx: DbTransaction,
	previous: typeof mcpCloudMonitor.$inferSelect | undefined,
	policySuccessor: string | null,
) {
	if (!previous) return;
	await tx
		.update(mcpCloudMonitor)
		.set({ successorId: policySuccessor ?? previous.successorId, revision: previous.revision + 1 })
		.where(eq(mcpCloudMonitor.id, previous.id));
}

export async function authorizeCloudPolicy(
	connection: CloudConnectionPrincipal,
	input: z.infer<typeof CloudEventArguments>,
	options: { database?: Pick<typeof db, "select">; lock?: boolean } = {},
) {
	const database = options.database ?? db;
	const agent = await resolveCloudAgent(connection, input.binding_id, options);
	requireCloudScopes(agent, ["events:subscribe", "yello:events", "chats:read"]);

	const query = database
		.select()
		.from(mcpCloudPolicy)
		.where(
			and(
				eq(mcpCloudPolicy.id, input.policy_version_id),
				eq(mcpCloudPolicy.logicalSubscriptionId, input.logical_subscription_id),
				eq(mcpCloudPolicy.bindingId, agent.bindingId),
				eq(mcpCloudPolicy.eventName, CLOUD_MESSAGE_EVENT),
				isNull(mcpCloudPolicy.revokedAt),
			),
		);

	const [policy] = await (options.lock ? query.for("share") : query);

	if (!policy || policy.chatId !== (input.chat_id ?? null))
		throw new CloudContextError("cloud_policy_filter_mismatch");

	return { agent, policy };
}

/** Callback success/failure is deliberately absent from context-read authority. */
export async function cloudDeliveryContext(
	connection: CloudConnectionPrincipal,
	deliveryId: string,
	options: { database?: Pick<typeof db, "select">; lock?: boolean } = {},
) {
	const database = options.database ?? db;

	let [row] = await database
		.select({
			delivery: mcpEventDelivery,
			subscription: mcpEventSubscription,
			unit: mcpCloudProcessing,
			policy: mcpCloudPolicy,
			message: mcpCloudMessage,
		})
		.from(mcpEventDelivery)
		.innerJoin(mcpEventSubscription, eq(mcpEventSubscription.id, mcpEventDelivery.subscriptionId))
		.innerJoin(mcpCloudProcessing, eq(mcpCloudProcessing.id, mcpEventDelivery.unitId))
		.innerJoin(mcpCloudPolicy, eq(mcpCloudPolicy.id, mcpCloudProcessing.policyId))
		.innerJoin(mcpCloudMessage, eq(mcpCloudMessage.id, mcpCloudProcessing.messageId))
		.where(
			and(
				eq(mcpEventDelivery.id, deliveryId),
				eq(mcpEventSubscription.grantId, connection.grantId),
				eq(mcpEventSubscription.policyId, mcpCloudPolicy.id),
				gt(mcpEventSubscription.expiresAt, new Date()),
				gt(mcpCloudMessage.expiresAt, new Date()),
				isNull(mcpCloudPolicy.revokedAt),
			),
		);

	if (!row) throw new CloudContextError("cloud_event_context_unavailable");
	const ceiling = connection.consentedScopes.filter((s) => row.subscription.scopeCeiling.includes(s));

	const agent = await resolveCloudAgent(
		{ ...connection, consentedScopes: ceiling, claims: { ...connection.claims, scope: ceiling.join(" ") } },
		row.unit.bindingId,
		options,
	);

	requireCloudScopes(agent, ["events:subscribe", "yello:events", "chats:read"]);

	if (options.lock) {
		const [policy] = await database
			.select()
			.from(mcpCloudPolicy)
			.where(and(eq(mcpCloudPolicy.id, row.policy.id), isNull(mcpCloudPolicy.revokedAt)))
			.for("share");

		const [subscription] = await database
			.select()
			.from(mcpEventSubscription)
			.where(and(eq(mcpEventSubscription.id, row.subscription.id), gt(mcpEventSubscription.expiresAt, new Date())))
			.for("share");

		if (
			!policy ||
			!subscription ||
			!agent.consentedScopes.every((scope) => !ceiling.includes(scope) || subscription.scopeCeiling.includes(scope))
		)
			throw new CloudContextError("cloud_event_authority_changed");
		row = { ...row, policy, subscription };
	}

	if (
		row.policy.bindingId !== row.unit.bindingId ||
		row.message.bindingId !== row.unit.bindingId ||
		row.message.sourceIdentity !== row.unit.sourceIdentity
	)
		throw new CloudContextError("cloud_event_source_mismatch");

	return { ...row, agent };
}

export async function cloudProcessingContext(
	connection: CloudConnectionPrincipal,
	unitId: string,
	tx: DbTransaction,
	fresh: boolean,
) {
	const [snapshot] = await tx.select().from(mcpCloudProcessing).where(eq(mcpCloudProcessing.id, unitId));

	if (!snapshot) throw new CloudContextError("cloud_processing_unavailable");
	let agent = await resolveCloudAgent(connection, snapshot.bindingId, { database: tx, lock: true });
	requireCloudScopes(agent, ["events:subscribe", "yello:events", "chats:read"]);
	let event: Awaited<ReturnType<typeof cloudDeliveryContext>> | undefined;

	if (fresh) {
		const deliveries = await tx
			.select({ id: mcpEventDelivery.id })
			.from(mcpEventDelivery)
			.innerJoin(mcpEventSubscription, eq(mcpEventSubscription.id, mcpEventDelivery.subscriptionId))
			.where(
				and(
					eq(mcpEventDelivery.unitId, unitId),
					eq(mcpEventSubscription.grantId, connection.grantId),
					gt(mcpEventSubscription.expiresAt, new Date()),
				),
			)
			.limit(1);

		if (!deliveries[0]) throw new CloudContextError("cloud_processing_subscription_required");
		event = await cloudDeliveryContext(connection, deliveries[0].id, { database: tx, lock: true });
		agent = event.agent;
	}

	const [unit] = await tx.select().from(mcpCloudProcessing).where(eq(mcpCloudProcessing.id, unitId)).for("update");

	if (!unit) throw new CloudContextError("cloud_processing_unavailable");

	return { unit, agent, event };
}

async function recoverCloudConfiguration(
	tx: DbTransaction,
	existing: typeof mcpCloudMonitor.$inferSelect | undefined,
	input: z.output<typeof CloudPolicyInput>,
	digest: string,
	bindingId: string,
) {
	const replay = await recoverCloudTransition(tx, bindingId, input, digest);

	if (replay) return replay;

	if (!existing) {
		if (input.predecessor_id || input.transition_id || input.reviewed_revision !== undefined)
			throw new CloudContextError("cloud_policy_transition_conflict", 409);

		return null;
	}

	if (!input.predecessor_id) {
		if (existing.intentDigest !== digest) throw new CloudContextError("cloud_policy_transition_required", 409);

		return storedCloudConfiguration(tx, existing);
	}

	{
		if (!input.transition_id || input.reviewed_revision === undefined)
			throw new CloudContextError("cloud_policy_transition_required", 409);

		if (existing.successorId && !input.new_monitor)
			throw new CloudContextError("cloud_policy_revision_conflict", 409);

		if (existing.revision !== input.reviewed_revision)
			throw new CloudContextError("cloud_policy_revision_conflict", 409);
	}

	return null;
}

async function storedCloudConfiguration(tx: DbTransaction, monitor: typeof mcpCloudMonitor.$inferSelect) {
	const [policy] = await tx.select().from(mcpCloudPolicy).where(eq(mcpCloudPolicy.id, monitor.policyId));

	if (!policy) throw new CloudContextError("cloud_policy_unavailable", 409);

	return cloudPolicyResult(monitor, policy);
}

async function recoverCloudTransition(
	tx: DbTransaction,
	bindingId: string,
	input: z.output<typeof CloudPolicyInput>,
	digest: string,
) {
	if (!input.transition_id) return null;

	const [prior] = await tx
		.select()
		.from(mcpCloudMonitor)
		.where(and(eq(mcpCloudMonitor.bindingId, bindingId), eq(mcpCloudMonitor.transitionId, input.transition_id)));

	if (!prior) return null;

	if (
		prior.intentDigest !== digest ||
		prior.setupPredecessorId !== input.predecessor_id ||
		prior.setupRevision !== input.reviewed_revision
	)
		throw new CloudContextError("cloud_policy_transition_conflict", 409);

	return storedCloudConfiguration(tx, prior);
}
