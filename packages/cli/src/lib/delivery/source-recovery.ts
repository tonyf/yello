import { resolveSessionContext } from "@/lib/session-context";
import { DeliveryFailure, sourceRecovery } from "./errors";
import type { ReceiverStore } from "./receiver-store";
import { credentials } from "./runtime";

/** Retire one unavailable or invalid chat checkpoint without resetting the receiver's other checkpoints. */
export async function forgetUnavailableSource(store: ReceiverStore, id: string, chatId: string, resetToTail = false) {
	const receiver = store.assertAssigned(id);
	if (resolveSessionContext().key !== receiver.assignment.contextKey)
		throw new DeliveryFailure(
			"This receiver belongs to another execution context.",
			"receiver_session_mismatch",
			"stop",
		);
	if (store.get(id).enabled)
		throw new DeliveryFailure("Pause the receiver before forgetting a source.", "receiver_enabled", "stop");
	const cursor = store.checkpoints(id).find((source) => source.chatId === chatId);
	if (!cursor)
		throw new DeliveryFailure(
			"This receiver has no saved checkpoint for the chat.",
			"receiver_source_not_found",
			"stop",
		);
	const runtime = await credentials(receiver);
	try {
		// HTTP errors can precede the identity handshake, so establish the captured identity first.
		await runtime.client.check();
		if (resetToTail) {
			const tail = await runtime.client.tail(chatId);
			return { receiverId: id, chatId, ...store.forgetSource(id, cursor, receiver.assignment.revision, tail) };
		}
		try {
			await runtime.client.validate(cursor);
		} catch (error) {
			if (!(error instanceof DeliveryFailure) || sourceRecovery.get(error.code) !== "forget") throw error;
			return { receiverId: id, chatId, ...store.forgetSource(id, cursor, receiver.assignment.revision) };
		}
		throw new DeliveryFailure(
			"The chat is still available and its checkpoint was retained. To skip unreadable history, use --reset-to-tail.",
			"receiver_source_available",
			"stop",
		);
	} finally {
		runtime.close();
	}
}
