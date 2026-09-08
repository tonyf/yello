import { resolveSessionContext, type SessionContext } from "@/lib/session-context";
import type { ReceiptSelector } from "./claude";
import { DeliveryFailure } from "./errors";
import { credentials, readBatch, requirePending } from "./runtime";
import type { ReceiverStore } from "./store";

export function validateAction(store: ReceiverStore, id: string, selector: ReceiptSelector, context?: SessionContext) {
	const receiver = store.assertAssigned(id, selector.revision);
	if (receiver.assignment) {
		const caller = context ?? resolveSessionContext();
		if (
			selector.receiverId !== id ||
			selector.revision !== receiver.assignment.revision ||
			caller.key !== receiver.assignment.contextKey
		)
			throw new DeliveryFailure(
				"The event does not belong to this context and assignment. Inspect agent status.",
				"assignment_changed",
				"stop",
			);
		if (selector.connectionGeneration && store.connection(id)?.generation !== selector.connectionGeneration)
			throw new DeliveryFailure("This receipt belongs to an old native connection.", "connection_changed", "stop");
	}
	return receiver;
}

export async function receiveEvent(
	store: ReceiverStore,
	id: string,
	batchId: string,
	selector: ReceiptSelector,
	context?: SessionContext,
) {
	const receiver = validateAction(store, id, selector, context);
	const runtime = await credentials(receiver);
	try {
		await runtime.client.check();
		return store.db
			.transaction(() => {
				validateAction(store, id, selector, context);
				const pending = store.pending(id);
				if (
					pending?.id === batchId &&
					pending.kind === "probe" &&
					selector.connectionGeneration !== pending.connectionGeneration
				)
					throw new DeliveryFailure(
						"Include this probe's connectionGeneration in its receipt.",
						"connection_changed",
						"stop",
					);
				return { acknowledged: true, advanced: store.acknowledge(id, batchId) };
			})
			.immediate();
	} finally {
		runtime.client.close();
		runtime.auth.destroy();
	}
}

export async function readEvent(
	store: ReceiverStore,
	id: string,
	batchId: string,
	selector: ReceiptSelector,
	context?: SessionContext,
) {
	const receiver = validateAction(store, id, selector, context);
	const result = await readBatch(receiver, requirePending(store, id, batchId));
	validateAction(store, id, selector, context);
	return result;
}

export async function replyToEvent(
	store: ReceiverStore,
	id: string,
	batchId: string,
	selector: ReceiptSelector,
	content: string,
) {
	const receiver = validateAction(store, id, selector);
	const pending = requirePending(store, id, batchId);
	if (pending.kind === "probe")
		throw new DeliveryFailure("A readiness probe has no chat to reply to.", "invalid_arguments", "stop");
	const runtime = await credentials(receiver);
	let reply: ReturnType<ReceiverStore["acquireReply"]> | undefined;
	try {
		await runtime.client.check();
		reply = store.db
			.transaction(() => {
				validateAction(store, id, selector);
				requirePending(store, id, batchId);
				return store.acquireReply(id);
			})
			.immediate();
		return await runtime.api.sendMessage(pending.batch.source.chatId, content, crypto.randomUUID());
	} finally {
		reply?.release();
		runtime.client.close();
		runtime.auth.destroy();
	}
}
