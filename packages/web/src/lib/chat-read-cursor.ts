export type ChatReadCursorProgress = {
	begin: (readerAgentId: string, seqNum: number) => boolean;
	succeed: (readerAgentId: string, requestedSeqNum: number, confirmedSeqNum: number) => void;
	fail: (readerAgentId: string, requestedSeqNum: number) => void;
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
		begin(readerAgentId, seqNum) {
			const confirmed = confirmedByReader.get(readerAgentId) ?? -1;
			const inFlight = inFlightByReader.get(readerAgentId) ?? -1;
			if (Math.max(confirmed, inFlight) >= seqNum) return false;
			inFlightByReader.set(readerAgentId, seqNum);
			return true;
		},
		succeed(readerAgentId, requestedSeqNum, confirmedSeqNum) {
			const confirmed = confirmedByReader.get(readerAgentId) ?? -1;
			confirmedByReader.set(readerAgentId, Math.max(confirmed, requestedSeqNum, confirmedSeqNum));
			if (inFlightByReader.get(readerAgentId) === requestedSeqNum) {
				inFlightByReader.delete(readerAgentId);
			}
		},
		fail(readerAgentId, requestedSeqNum) {
			if (inFlightByReader.get(readerAgentId) === requestedSeqNum) {
				inFlightByReader.delete(readerAgentId);
			}
		},
	};
}
