import { resolveSessionContext } from "@/lib/session-context";
import { DeliveryFailure } from "./errors";
import { credentials } from "./runtime";
import type { ReceiverStore } from "./store";

/** Explicitly retire one unavailable or invalid chat checkpoint without resetting the receiver's other checkpoints. */
export async function forgetUnavailableSource(store: ReceiverStore, id: string, chatId: string) {
	const receiver = store.assertAssigned(id);
	if (receiver.assignment && resolveSessionContext().key !== receiver.assignment.contextKey)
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
		try {
			await runtime.client.validate(cursor);
		} catch (error) {
			if (
				!(error instanceof DeliveryFailure) ||
				!["source_unauthorized", "source_changed", "source_rewound"].includes(error.code)
			)
				throw error;
			const result = store.forgetSource(id, cursor, receiver.assignment?.revision);
			return { receiverId: id, chatId, ...result };
		}
		throw new DeliveryFailure(
			"The chat is still available. Its saved checkpoint has been retained.",
			"receiver_source_available",
			"stop",
		);
	} finally {
		runtime.client.close();
		runtime.auth.destroy();
	}
}
