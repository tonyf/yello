import { RangeNotSatisfiableError, S2Error } from "@s2-dev/streamstore";
import { DirectionalError, type DirectionalStore } from "@server/features/chat/directional-store";
import { type ConversationCursor, encodeConversationCursor, positionNumber } from "@server/protocol/directional";

export class DroppedChatHistoryError extends DirectionalError {
	constructor() {
		super("history_dropped");
	}
}

/** A nonzero tail survives S2 retention. Probe the beginning so a recent page
 * cannot make a partially trimmed conversation appear complete in Activity.
 */
export async function retainedChatCursor(store: DirectionalStore, signal: AbortSignal) {
	try {
		const cursor = await store.cursor(null, undefined, signal);
		await Promise.all(
			cursor.directions.map(async (direction) => {
				if (!positionNumber(direction.tail)) return;

				for await (const _entry of store.scan(direction, "0", "1", signal)) {
					// scan verifies that the first retained record is still sequence zero.
				}
			}),
		);

		return cursor;
	} catch (error) {
		rethrowHistoryFailure(error);
	}
}

/** Retention can advance after the initial probe, including between pages. */
export async function retainedChatHistory(
	store: DirectionalStore,
	limit: number,
	cursor: ConversationCursor,
	signal: AbortSignal,
) {
	try {
		return await store.historyBefore(limit, null, encodeConversationCursor(cursor), signal);
	} catch (error) {
		rethrowHistoryFailure(error);
	}
}

function rethrowHistoryFailure(cause: unknown): never {
	if (
		(cause instanceof RangeNotSatisfiableError &&
			!!cause.tail &&
			Number.isSafeInteger(cause.tail.seq_num) &&
			cause.tail.seq_num > 0) ||
		(cause instanceof S2Error && cause.status === 404) ||
		(cause instanceof DirectionalError && ["history_gap", "history_unavailable"].includes(cause.code))
	)
		throw new DroppedChatHistoryError();

	throw cause;
}
