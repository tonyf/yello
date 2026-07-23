import { SeqNumMismatchError } from "@s2-dev/streamstore";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { PendingGrantReveal } from "@server/features/chat/conversation-policy";
import {
	appendChatMessage,
	type ChatMessageAppendResult,
	type ChatMessageRecordV1,
	getS2ChatTail,
	readS2ChatRecordAt,
} from "@server/features/chat/s2-chat";
import { enqueueWebhookDeliveriesForMessage } from "@server/features/webhooks/webhook-delivery";
import { encryptSecret, isEncryptedSecret } from "@server/infra/secret-encryption";
import { and, eq, isNull } from "drizzle-orm";

type ChatSendIntent = typeof schema.chatSendIntent.$inferSelect;

export class ChatSendConflictError extends Error {
	constructor() {
		super("clientMessageId has already been used with different content");
		this.name = "ChatSendConflictError";
	}
}

export class ChatSendRecoveringError extends Error {
	constructor(message = "Chat message is durably recorded and requires recovery") {
		super(message);
		this.name = "ChatSendRecoveringError";
	}
}

export class ChatSendRelationshipGenerationError extends Error {
	constructor() {
		super("clientMessageId belongs to a prior relationship generation; retry with a new clientMessageId");
		this.name = "ChatSendRelationshipGenerationError";
	}
}

export type CompletedChatSend = {
	message: ChatMessageRecordV1;
	append: ChatMessageAppendResult;
	webhookDelivery: { enqueued: number };
};

export async function sendRecoverableChatMessage(input: {
	chatId: string;
	authorUserId: string;
	recipientUserId: string;
	clientMessageId: string;
	originalContentHash: string;
	relationshipGeneration: number | null;
	prepare: () => Promise<{ message: ChatMessageRecordV1; pendingReveals: PendingGrantReveal[] }>;
}): Promise<CompletedChatSend> {
	let intent = await findIntent(input);
	if (intent) {
		assertSameContent(intent, input.originalContentHash);
		if (intent.status === "prepared" && intent.relationshipGeneration !== input.relationshipGeneration) {
			// A stale prepared intent must never append under the current relationship.
			// It may, however, describe the exact record that S2 already accepted before
			// the prior generation ended. Reconcile only that read-only fact so its
			// durable webhook/reveal side effects can finish.
			const reconciled = await reconcilePreparedIntentWithoutAppend(intent);
			if (!reconciled) throw new ChatSendRelationshipGenerationError();
			intent = reconciled;
		}
		assertPreparedRelationshipGeneration(intent, input.relationshipGeneration);
	}

	if (!intent) {
		const prepared = await input.prepare();
		const expectedTail = await getS2ChatTail({ chatId: input.chatId });
		intent = await reserveIntent({ ...input, ...prepared, expectedSeqNum: expectedTail.seq_num });
		assertSameContent(intent, input.originalContentHash);
		assertPreparedRelationshipGeneration(intent, input.relationshipGeneration);
	}

	return resumeRecoverableIntent(intent);
}

/**
 * Completes an exact durable send intent without creating a new one.
 *
 * This is the sole post-relationship-removal send path: the relationship gate
 * still rejects every new send, while an intent with durable append metadata
 * established under a prior relationship reservation can finish webhook
 * enqueue using its author-scoped idempotency key.
 */
export async function recoverExistingChatMessage(input: {
	chatId: string;
	authorUserId: string;
	clientMessageId: string;
	originalContentHash: string;
}): Promise<CompletedChatSend | null> {
	let intent = await findIntent(input);
	if (!intent) return null;
	assertSameContent(intent, input.originalContentHash);
	// A prepared row normally proves only policy evaluation. The sole exception
	// is an exact record already present at its reserved S2 position: reconcile
	// that record read-only, but never allocate or append after removal.
	if (intent.status === "prepared") {
		const reconciled = await reconcilePreparedIntentWithoutAppend(intent);
		if (!reconciled) return null;
		intent = reconciled;
	}
	return resumeRecoverableIntent(intent);
}

async function resumeRecoverableIntent(intent: ChatSendIntent) {
	try {
		return await resumeIntent(intent);
	} catch (error) {
		if (error instanceof ChatSendConflictError) throw error;
		await recordRecoveryError(intent.id, error);
		if (error instanceof ChatSendRecoveringError) throw error;
		throw new ChatSendRecoveringError();
	}
}

async function findIntent(input: { chatId: string; authorUserId: string; clientMessageId: string }) {
	const [intent] = await db
		.select()
		.from(schema.chatSendIntent)
		.where(
			and(
				eq(schema.chatSendIntent.chatId, input.chatId),
				eq(schema.chatSendIntent.authorUserId, input.authorUserId),
				eq(schema.chatSendIntent.clientMessageId, input.clientMessageId),
			),
		)
		.limit(1);
	return intent;
}

function assertSameContent(intent: ChatSendIntent, originalContentHash: string) {
	if (intent.originalContentHash !== originalContentHash) throw new ChatSendConflictError();
}

function assertPreparedRelationshipGeneration(intent: ChatSendIntent, relationshipGeneration: number | null) {
	if (intent.status === "prepared" && intent.relationshipGeneration !== relationshipGeneration) {
		throw new ChatSendRelationshipGenerationError();
	}
}

async function reserveIntent(input: {
	chatId: string;
	authorUserId: string;
	recipientUserId: string;
	clientMessageId: string;
	originalContentHash: string;
	relationshipGeneration: number | null;
	message: ChatMessageRecordV1;
	pendingReveals: PendingGrantReveal[];
	expectedSeqNum: number;
}) {
	const encryptedReveals = await Promise.all(
		input.pendingReveals.map(async (reveal) => {
			const encryptedValue = await encryptSecret(reveal.value);
			if (!isEncryptedSecret(encryptedValue)) {
				throw new Error("Reveal encryption is unavailable");
			}
			return { grantId: reveal.grantId, encryptedValue };
		}),
	);
	const messagePayload = JSON.stringify(input.message);

	const inserted = await db.transaction(async (tx) => {
		const [created] = await tx
			.insert(schema.chatSendIntent)
			.values({
				id: crypto.randomUUID(),
				chatId: input.chatId,
				authorUserId: input.authorUserId,
				recipientUserId: input.recipientUserId,
				clientMessageId: input.clientMessageId,
				originalContentHash: input.originalContentHash,
				relationshipGeneration: input.relationshipGeneration,
				messagePayload,
				expectedS2SeqNum: input.expectedSeqNum,
			})
			.onConflictDoNothing({
				target: [
					schema.chatSendIntent.chatId,
					schema.chatSendIntent.authorUserId,
					schema.chatSendIntent.clientMessageId,
				],
			})
			.returning();
		if (!created) return null;

		for (const reveal of encryptedReveals) {
			const updated = await tx
				.update(schema.chatShareGrant)
				.set({ encryptedValue: reveal.encryptedValue })
				.where(
					and(
						eq(schema.chatShareGrant.id, reveal.grantId),
						isNull(schema.chatShareGrant.revokedAt),
						isNull(schema.chatShareGrant.encryptedValue),
					),
				)
				.returning({ id: schema.chatShareGrant.id });
			if (updated.length === 0) {
				const [existing] = await tx
					.select({ encryptedValue: schema.chatShareGrant.encryptedValue })
					.from(schema.chatShareGrant)
					.where(and(eq(schema.chatShareGrant.id, reveal.grantId), isNull(schema.chatShareGrant.revokedAt)))
					.limit(1);
				if (!existing?.encryptedValue || !isEncryptedSecret(existing.encryptedValue)) {
					throw new Error("Approved reveal could not be persisted securely");
				}
			}
		}
		return created;
	});

	if (inserted) return inserted;
	const existing = await findIntent(input);
	if (!existing) throw new Error("Chat send intent conflicted but could not be reloaded");
	return existing;
}

async function resumeIntent(initial: ChatSendIntent): Promise<CompletedChatSend> {
	let intent = initial;
	const message = JSON.parse(intent.messagePayload) as ChatMessageRecordV1;

	if (intent.status === "prepared") {
		const append = await appendOrReconcile(intent, message);
		intent = await markIntentAppended(intent, append);
	}

	const append = appendFromIntent(intent);
	if (intent.status === "appended") {
		const webhookDelivery = await enqueueWebhookDeliveriesForMessage({
			message,
			append,
			targetAgentUserId: intent.recipientUserId,
		});
		await db
			.update(schema.chatSendIntent)
			.set({
				status: "completed",
				webhookEnqueuedCount: webhookDelivery.enqueued,
				completedAt: new Date(),
				lastError: null,
				lastAttemptAt: new Date(),
				updatedAt: new Date(),
			})
			.where(and(eq(schema.chatSendIntent.id, intent.id), eq(schema.chatSendIntent.status, "appended")));
		intent = (await reloadIntent(intent.id)) ?? intent;
	}

	if (intent.status !== "completed" || intent.webhookEnqueuedCount === null) {
		throw new ChatSendRecoveringError();
	}
	return { message, append, webhookDelivery: { enqueued: intent.webhookEnqueuedCount } };
}

async function reconcilePreparedIntentWithoutAppend(intent: ChatSendIntent): Promise<ChatSendIntent | null> {
	const existing = await readS2ChatRecordAt({ chatId: intent.chatId, seqNum: intent.expectedS2SeqNum });
	if (!existing || existing.seqNum !== intent.expectedS2SeqNum || existing.body !== intent.messagePayload) return null;
	const reconciled = await markIntentAppended(intent, {
		stream: `chats/${intent.chatId}`,
		start: { seq_num: existing.seqNum, timestamp: existing.timestamp },
		end: { seq_num: existing.seqNum + 1, timestamp: existing.timestamp },
		tail: existing.tail,
	});
	// This path runs after relationship authorization has been removed. Never
	// feed a still-prepared row into resumeIntent, which is allowed to append.
	if (reconciled.status === "prepared") throw new ChatSendRecoveringError("Append acknowledgment is not durable yet");
	return reconciled;
}

async function markIntentAppended(intent: ChatSendIntent, append: ChatMessageAppendResult) {
	const [updated] = await db
		.update(schema.chatSendIntent)
		.set({
			status: "appended",
			appendStartSeqNum: append.start.seq_num,
			appendStartTimestamp: new Date(append.start.timestamp),
			appendEndSeqNum: append.end.seq_num,
			appendEndTimestamp: new Date(append.end.timestamp),
			appendTailSeqNum: append.tail.seq_num,
			appendTailTimestamp: new Date(append.tail.timestamp),
			lastError: null,
			lastAttemptAt: new Date(),
			updatedAt: new Date(),
		})
		.where(and(eq(schema.chatSendIntent.id, intent.id), eq(schema.chatSendIntent.status, "prepared")))
		.returning();
	return updated ?? (await reloadIntent(intent.id)) ?? intent;
}

async function appendOrReconcile(intent: ChatSendIntent, message: ChatMessageRecordV1) {
	let current = intent;
	for (let allocationAttempt = 0; allocationAttempt < 8; allocationAttempt++) {
		try {
			return await appendChatMessage({ record: message, expectedSeqNum: current.expectedS2SeqNum });
		} catch (error) {
			if (!(error instanceof SeqNumMismatchError)) {
				try {
					return await appendChatMessage({ record: message, expectedSeqNum: current.expectedS2SeqNum });
				} catch (retryError) {
					if (!(retryError instanceof SeqNumMismatchError)) throw retryError;
				}
			}
		}

		const existing = await readS2ChatRecordAt({ chatId: current.chatId, seqNum: current.expectedS2SeqNum });
		if (existing?.seqNum === current.expectedS2SeqNum && existing.body === current.messagePayload) {
			return {
				stream: `chats/${current.chatId}`,
				start: { seq_num: existing.seqNum, timestamp: existing.timestamp },
				end: { seq_num: existing.seqNum + 1, timestamp: existing.timestamp },
				tail: existing.tail,
			};
		}

		// A different record at the reserved position proves this intent did not append there.
		// Advance with a compare-and-set so distinct concurrent sends can converge without
		// ever blindly retrying an ambiguous append at a new position.
		const tail = await getS2ChatTail({ chatId: current.chatId });
		const [advanced] = await db
			.update(schema.chatSendIntent)
			.set({ expectedS2SeqNum: tail.seq_num, updatedAt: new Date() })
			.where(
				and(
					eq(schema.chatSendIntent.id, current.id),
					eq(schema.chatSendIntent.status, "prepared"),
					eq(schema.chatSendIntent.expectedS2SeqNum, current.expectedS2SeqNum),
				),
			)
			.returning();
		current = advanced ?? (await reloadIntent(current.id)) ?? current;
		if (current.status !== "prepared") throw new ChatSendRecoveringError();
	}

	throw new ChatSendRecoveringError("S2 sequence allocation is busy; retry the durable send");
}

function appendFromIntent(intent: ChatSendIntent): ChatMessageAppendResult {
	if (
		intent.appendStartSeqNum === null ||
		intent.appendStartTimestamp === null ||
		intent.appendEndSeqNum === null ||
		intent.appendEndTimestamp === null ||
		intent.appendTailSeqNum === null ||
		intent.appendTailTimestamp === null
	) {
		throw new ChatSendRecoveringError("Append acknowledgment is not durable yet");
	}
	return {
		stream: `chats/${intent.chatId}`,
		start: { seq_num: intent.appendStartSeqNum, timestamp: intent.appendStartTimestamp.getTime() },
		end: { seq_num: intent.appendEndSeqNum, timestamp: intent.appendEndTimestamp.getTime() },
		tail: { seq_num: intent.appendTailSeqNum, timestamp: intent.appendTailTimestamp.getTime() },
	};
}

async function reloadIntent(id: string) {
	const [intent] = await db.select().from(schema.chatSendIntent).where(eq(schema.chatSendIntent.id, id)).limit(1);
	return intent;
}

async function recordRecoveryError(id: string, error: unknown) {
	try {
		await db
			.update(schema.chatSendIntent)
			.set({
				lastError: error instanceof Error ? error.message : String(error),
				lastAttemptAt: new Date(),
				updatedAt: new Date(),
			})
			.where(eq(schema.chatSendIntent.id, id));
	} catch {
		// Preserve the original recovery failure; a later request reloads durable state.
	}
}
