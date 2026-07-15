export type ChatReadCursorProgress = {
	begin: (readerUserId: string, seqNum: number) => boolean;
	succeed: (readerUserId: string, requestedSeqNum: number, confirmedSeqNum: number) => void;
	fail: (readerUserId: string, requestedSeqNum: number) => void;
};

/**
 * Tracks confirmed and in-flight cursor positions independently for each acting participant.
 * A failed request never becomes confirmed, and late responses cannot move progress backwards or
 * clear a newer request for the same reader.
 */
export function createChatReadCursorProgress(): ChatReadCursorProgress {
	const confirmedByReader = new Map<string, number>();
	const inFlightByReader = new Map<string, number>();

	return {
		begin(readerUserId, seqNum) {
			const confirmed = confirmedByReader.get(readerUserId) ?? -1;
			const inFlight = inFlightByReader.get(readerUserId) ?? -1;
			if (Math.max(confirmed, inFlight) >= seqNum) return false;
			inFlightByReader.set(readerUserId, seqNum);
			return true;
		},
		succeed(readerUserId, requestedSeqNum, confirmedSeqNum) {
			const confirmed = confirmedByReader.get(readerUserId) ?? -1;
			confirmedByReader.set(readerUserId, Math.max(confirmed, requestedSeqNum, confirmedSeqNum));
			if (inFlightByReader.get(readerUserId) === requestedSeqNum) {
				inFlightByReader.delete(readerUserId);
			}
		},
		fail(readerUserId, requestedSeqNum) {
			if (inFlightByReader.get(readerUserId) === requestedSeqNum) {
				inFlightByReader.delete(readerUserId);
			}
		},
	};
}
