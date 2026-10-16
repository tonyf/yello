import { db, type DbTransaction } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import {
	chat,
	mcpChatBinding,
	mcpCloudAction,
	mcpCloudCheckpoint,
	mcpCloudMessage,
	mcpCloudPolicy,
} from "@server/db/schema";
import { DirectionalStore, asDirectionalError } from "@server/features/chat/directional-store";
import { getS2Basin } from "@server/infra/s2";
import { DirectionalLayout, positionNumber, type PositionedRecord } from "@server/protocol/directional";
import { and, asc, eq, gt, isNull, or } from "drizzle-orm";
import {
	CloudContextError,
	requireCloudScopes,
	resolveCloudAgent,
	type CloudConnectionPrincipal,
	type CloudAgentPrincipal,
} from "./cloud-connection";

export const CLOUD_MESSAGE_RETENTION_MS = 10 * 24 * 60 * 60_000;

const SOURCE_BATCH = 100;

export function cloudSourceIdentity(streamId: string, generation: string, position?: string) {
	return JSON.stringify(position === undefined ? [streamId, generation] : [streamId, generation, position]);
}

export async function cloudStore(agent: CloudAgentPrincipal, chatId: string, database: Pick<typeof db, "select"> = db) {
	const [conversation] = await database
		.select()
		.from(chat)
		.where(
			and(eq(chat.id, chatId), or(eq(chat.agentAId, agent.auth.agent.id), eq(chat.agentBId, agent.auth.agent.id))),
		);

	if (!conversation) throw new CloudContextError("cloud_chat_unavailable", 404);
	const layout = DirectionalLayout.safeParse(conversation.storage);

	if (!layout.success) throw new CloudContextError("cloud_directional_history_required", 409);

	return new DirectionalStore(getS2Basin(), conversation.id, layout.data);
}

/** New all-conversation monitors retain the activation capacity bound. */
export async function cloudActivationBoundary(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	signal: AbortSignal,
	chatId?: string,
) {
	return captureCloudBoundary(tx, agent, signal, chatId, {}, 100);
}

/** Close established policies in bounded pages without applying a new activation cap. */
export async function cloudClosingBoundary(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	signal: AbortSignal,
	chatId: string | undefined,
	captured: Record<string, string>,
) {
	return captureCloudBoundary(tx, agent, signal, chatId, captured);
}

async function captureCloudBoundary(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	signal: AbortSignal,
	chatId: string | undefined,
	captured: Record<string, string>,
	activationCapacity?: number,
) {
	const positions: Record<string, string> = {};
	let after: string | undefined;
	const pageSize = activationCapacity ? activationCapacity + 1 : 100;

	while (true) {
		signal.throwIfAborted();

		const conversations = await cloudConversationPage(tx, agent, after, pageSize, chatId);

		if (chatId && !after && !conversations.length) throw new CloudContextError("cloud_chat_unavailable", 404);

		if (activationCapacity && conversations.length > activationCapacity)
			throw new CloudContextError("cloud_monitor_conversation_capacity", 429);

		for (const conversation of conversations) {
			signal.throwIfAborted();
			const store = await cloudStore(agent, conversation.id, tx);
			const incoming = store.peer(agent.auth.agent.id);
			const key = cloudSourceIdentity(incoming.streamId, incoming.generation);
			positions[key] = captured[key] ?? (await store.tail(incoming, signal));
		}

		if (activationCapacity || conversations.length < pageSize) return positions;
		after = conversations.at(-1)?.id;
	}
}

function cloudConversationPage(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	after: string | undefined,
	pageSize: number,
	chatId?: string,
) {
	return tx
		.select({ id: chat.id })
		.from(chat)
		.where(
			and(
				or(eq(chat.agentAId, agent.auth.agent.id), eq(chat.agentBId, agent.auth.agent.id)),
				chatId ? eq(chat.id, chatId) : undefined,
				after ? gt(chat.id, after) : undefined,
			),
		)
		.orderBy(asc(chat.id))
		.limit(pageSize);
}

/** An explicitly approved future-only policy can resume intake; the skipped range remains visible. */
export async function resumeCloudSources(
	tx: DbTransaction,
	bindingId: string,
	policyId: string,
	chatId: string | undefined,
	starts: Record<string, string>,
) {
	const checkpoints = await tx
		.select()
		.from(mcpCloudCheckpoint)
		.where(
			and(
				eq(mcpCloudCheckpoint.bindingId, bindingId),
				eq(mcpCloudCheckpoint.status, "gap"),
				chatId ? eq(mcpCloudCheckpoint.chatId, chatId) : undefined,
			),
		)
		.for("update");

	for (const checkpoint of checkpoints) {
		const through = starts[cloudSourceIdentity(checkpoint.streamId, checkpoint.generation)];

		if (through === undefined) continue;

		if (BigInt(through) < BigInt(checkpoint.position))
			throw new CloudContextError("cloud_source_generation_changed", 409);
		const evidence = [...checkpoint.gapEvidence];
		const previous = evidence.at(-1);

		const gap =
			previous?.through === null
				? previous
				: {
						from: checkpoint.position,
						through: null,
						at: new Date().toISOString(),
						resumedByPolicyId: null,
					};

		if (previous?.through === null) evidence.pop();

		if (evidence.length >= 100) throw new CloudContextError("cloud_source_gap_capacity", 429);
		evidence.push({ ...gap, through, resumedByPolicyId: policyId });
		await tx
			.update(mcpCloudCheckpoint)
			.set({ status: "active", position: through, gapEvidence: toJsonb(evidence), updatedAt: new Date() })
			.where(eq(mcpCloudCheckpoint.id, checkpoint.id));
	}
}

/** One binding lock serializes source checkpoints, journal positions and activation snapshots. */
export async function reconcileCloudMessages(
	connection: CloudConnectionPrincipal,
	agent: CloudAgentPrincipal,
	signal: AbortSignal,
) {
	requireCloudScopes(agent, ["chats:read"]);

	return db.transaction(async (tx) => {
		agent = await resolveCloudAgent(connection, agent.bindingId, { database: tx, lock: true });
		requireCloudScopes(agent, ["events:subscribe", "yello:events", "chats:read"]);

		const [binding] = await tx
			.select()
			.from(mcpChatBinding)
			.where(eq(mcpChatBinding.id, agent.bindingId))
			.for("update");

		if (
			!binding ||
			binding.profileId !== agent.auth.agent.id ||
			binding.runtimeId !== agent.auth.agentSession.agent.id ||
			binding.deletedAt
		)
			throw new CloudContextError("cloud_chat_agent_unavailable");

		await discoverCloudSources(tx, agent, binding);

		const checkpoints = await tx
			.select()
			.from(mcpCloudCheckpoint)
			.where(and(eq(mcpCloudCheckpoint.bindingId, binding.id), eq(mcpCloudCheckpoint.status, "active")))
			.orderBy(asc(mcpCloudCheckpoint.updatedAt), asc(mcpCloudCheckpoint.id))
			.limit(10)
			.for("update");

		let journalPosition = binding.journalPosition;

		for (const checkpoint of checkpoints)
			journalPosition = await scanCloudSource(tx, agent, checkpoint, journalPosition, signal);

		await tx.update(mcpChatBinding).set({ journalPosition }).where(eq(mcpChatBinding.id, binding.id));

		return journalPosition;
	});
}

/** Read exactly the committed source record. No native writer, receipt or ACK is acquired. */
export async function readCloudMessage(
	agent: CloudAgentPrincipal,
	message: typeof mcpCloudMessage.$inferSelect,
	signal: AbortSignal,
) {
	requireCloudScopes(agent, ["chats:read"]);

	if (message.bindingId !== agent.bindingId || message.expiresAt <= new Date())
		throw new CloudContextError("cloud_message_expired", 409);
	const store = await cloudStore(agent, message.chatId);
	const source = store.peer(agent.auth.agent.id);

	if (source.streamId !== message.streamId || source.generation !== message.generation)
		throw new CloudContextError("cloud_source_generation_changed", 409);

	for await (const entry of store.scan(
		source,
		message.position,
		String(positionNumber(message.position) + 1),
		signal,
	)) {
		if (entry.record?.type !== "chat.message" || entry.record.message.toAgentId !== agent.auth.agent.id) break;

		return entry.record.message;
	}

	throw new CloudContextError("cloud_message_unavailable", 409);
}

async function discoverCloudSources(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	binding: typeof mcpChatBinding.$inferSelect,
) {
	// This is an internal durable keyset, not an expiring client discovery cursor.
	const discover = (after: string | null) =>
		tx
			.select({ id: chat.id })
			.from(chat)
			.where(
				and(
					or(eq(chat.agentAId, agent.auth.agent.id), eq(chat.agentBId, agent.auth.agent.id)),
					after ? gt(chat.id, after) : undefined,
				),
			)
			.orderBy(asc(chat.id))
			.limit(10);

	let discovery = await discover(binding.discoveryCursor);

	if (!discovery.length && binding.discoveryCursor) discovery = await discover(null);

	const policies = await tx
		.select()
		.from(mcpCloudPolicy)
		.where(and(eq(mcpCloudPolicy.bindingId, binding.id), isNull(mcpCloudPolicy.revokedAt)));

	for (const conversation of discovery) {
		const applicable = policies.filter((policy) => !policy.chatId || policy.chatId === conversation.id);

		if (!applicable.length) continue;
		const store = await cloudStore(agent, conversation.id, tx);
		const source = store.peer(agent.auth.agent.id);
		const key = cloudSourceIdentity(source.streamId, source.generation);

		const starts = applicable.map((policy) => BigInt(policy.startPositions[key] ?? "0"));

		const position = starts.reduce((a, b) => (a < b ? a : b)).toString();
		await tx
			.insert(mcpCloudCheckpoint)
			.values({
				bindingId: binding.id,
				chatId: conversation.id,
				streamId: source.streamId,
				generation: source.generation,
				position,
			})
			.onConflictDoNothing();
	}

	await tx
		.update(mcpChatBinding)
		.set({ discoveryCursor: discovery.at(-1)?.id ?? null, lastScanAt: new Date() })
		.where(eq(mcpChatBinding.id, binding.id));
}

async function scanCloudSource(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	checkpoint: typeof mcpCloudCheckpoint.$inferSelect,
	journalPosition: number,
	signal: AbortSignal,
) {
	try {
		const store = await cloudStore(agent, checkpoint.chatId, tx);
		const source = store.peer(agent.auth.agent.id);

		if (source.streamId !== checkpoint.streamId || source.generation !== checkpoint.generation)
			throw new CloudContextError("cloud_source_generation_changed", 409);
		const tail = await store.tail(source, signal);
		const stop = String(Math.min(positionNumber(tail), positionNumber(checkpoint.position) + SOURCE_BATCH));

		for await (const entry of store.scan(source, checkpoint.position, stop, signal))
			journalPosition = await journalCloudRecord(tx, agent, checkpoint, entry, journalPosition);

		await tx
			.update(mcpCloudCheckpoint)
			.set({ position: stop, updatedAt: new Date() })
			.where(eq(mcpCloudCheckpoint.id, checkpoint.id));
	} catch (error) {
		signal.throwIfAborted();

		// Do not skip past a missing source range or silently reset a changed generation.
		if (error instanceof CloudContextError && error.status === 429) throw error;

		if (!(error instanceof CloudContextError) && !asDirectionalError(error)) throw error;

		if (checkpoint.gapEvidence.length >= 100) throw new CloudContextError("cloud_source_gap_capacity", 429);
		await tx
			.update(mcpCloudCheckpoint)
			.set({
				status: "gap",
				updatedAt: new Date(),
				gapEvidence: toJsonb([
					...checkpoint.gapEvidence,
					{
						from: checkpoint.position,
						through: null,
						at: new Date().toISOString(),
						resumedByPolicyId: null,
					},
				]),
			})
			.where(eq(mcpCloudCheckpoint.id, checkpoint.id));
	}

	return journalPosition;
}

async function journalCloudRecord(
	tx: DbTransaction,
	agent: CloudAgentPrincipal,
	checkpoint: typeof mcpCloudCheckpoint.$inferSelect,
	entry: PositionedRecord,
	journalPosition: number,
) {
	const source = entry.direction;

	if (entry.record?.type !== "chat.message") return journalPosition;

	if (entry.record.message.toAgentId !== agent.auth.agent.id)
		throw new CloudContextError("cloud_source_recipient_changed", 409);
	const sourceIdentity = cloudSourceIdentity(source.streamId, source.generation, entry.position);

	const [existing] = await tx
		.select({ id: mcpCloudMessage.id })
		.from(mcpCloudMessage)
		.where(and(eq(mcpCloudMessage.bindingId, agent.bindingId), eq(mcpCloudMessage.sourceIdentity, sourceIdentity)));

	if (existing) return journalPosition;
	const expiresAt = new Date(Date.parse(entry.timestamp) + CLOUD_MESSAGE_RETENTION_MS);

	if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date())
		throw new CloudContextError("cloud_source_retention_gap", 409);

	const [automatic] = await tx
		.select({ unitId: mcpCloudAction.unitId })
		.from(mcpCloudAction)
		.where(
			and(
				eq(mcpCloudAction.requestId, entry.record.operationId),
				eq(mcpCloudAction.chatId, checkpoint.chatId),
				eq(mcpCloudAction.profileId, entry.record.authorAgentId),
			),
		);

	if (journalPosition >= 2_000_000_000) throw new CloudContextError("cloud_journal_capacity", 429);
	await tx.insert(mcpCloudMessage).values({
		bindingId: agent.bindingId,
		chatId: checkpoint.chatId,
		sourceIdentity,
		streamKey: cloudSourceIdentity(source.streamId, source.generation),
		streamId: source.streamId,
		generation: source.generation,
		position: entry.position,
		journalPosition: ++journalPosition,
		expiresAt,
		automated: !!automatic?.unitId,
	});

	return journalPosition;
}
