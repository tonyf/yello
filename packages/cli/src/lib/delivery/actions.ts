import { createHash } from "node:crypto";
import { resolveSessionContext, type SessionContext } from "@/lib/session-context";
import type { ReceiptSelector } from "./claude";
import { DeliveryFailure } from "./errors";
import type { ReceiverStore } from "./receiver-store";
import { credentials, readBatch } from "./runtime";

/** Every action names the receiver, the assignment revision it saw, and runs from the assigned context. */
export function validateAction(store: ReceiverStore, id: string, selector: ReceiptSelector, context?: SessionContext) {
	const receiver = store.assertAssigned(id, selector.revision);
	const caller = context ?? resolveSessionContext();
	if (selector.receiverId !== id || caller.key !== receiver.assignment.contextKey)
		throw new DeliveryFailure(
			"The event does not belong to this context and assignment. Inspect agent status.",
			"assignment_changed",
			"stop",
		);
	if (selector.connectionGeneration && store.connection(id)?.generation !== selector.connectionGeneration)
		throw new DeliveryFailure("This receipt belongs to an old native connection.", "connection_changed", "stop");
	return receiver;
}

function requireHead(store: ReceiverStore, id: string, batchId: string) {
	const head = store.head(id);
	if (head?.id !== batchId)
		throw new DeliveryFailure("Batch is not this receiver's current event.", "receiver_batch_mismatch", "stop");
	return head;
}

/** Receipt is local: it advances the queue and needs no server round trip. */
export function acknowledgeEvent(
	store: ReceiverStore,
	id: string,
	batchId: string,
	selector: ReceiptSelector,
	context?: SessionContext,
	now = Date.now(),
) {
	return store.transaction(() => {
		validateAction(store, id, selector, context);
		const head = store.head(id);
		if (head?.id === batchId && head.kind === "probe" && selector.connectionGeneration !== head.connectionGeneration)
			throw new DeliveryFailure(
				"Include this probe's connectionGeneration in its receipt.",
				"connection_changed",
				"stop",
			);
		return { acknowledged: true, advanced: store.acknowledge(id, batchId, now) };
	});
}

export async function readEvent(
	store: ReceiverStore,
	id: string,
	batchId: string,
	selector: ReceiptSelector,
	context?: SessionContext,
) {
	const receiver = validateAction(store, id, selector, context);
	const result = await readBatch(receiver, requireHead(store, id, batchId));
	validateAction(store, id, selector, context);
	return result;
}

/** Reply with the receiver's captured credentials; the reservation blocks receipt and switching meanwhile. */
export async function replyToEvent(
	store: ReceiverStore,
	id: string,
	batchId: string,
	selector: ReceiptSelector,
	content: string,
) {
	const receiver = validateAction(store, id, selector);
	const head = requireHead(store, id, batchId);
	if (head.kind === "probe")
		throw new DeliveryFailure("A readiness probe has no chat to reply to.", "invalid_arguments", "stop");
	const runtime = await credentials(receiver);
	let reply: ReturnType<ReceiverStore["acquireReply"]> | undefined;
	try {
		await readBatch(receiver, head);
		reply = store.transaction(() => {
			validateAction(store, id, selector);
			requireHead(store, id, batchId);
			return store.acquireReply(id);
		});
		// A process restart or uncertain response must reuse the same server idempotency key.
		const key = createHash("sha256")
			.update(JSON.stringify(["yello.delivery.reply.v1", id, batchId, content]))
			.digest("hex");
		return await runtime.api.sendMessage(head.batch.source.chatId, content, key);
	} finally {
		reply?.release();
		runtime.close();
	}
}
