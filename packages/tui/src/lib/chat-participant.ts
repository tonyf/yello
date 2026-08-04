export function resolveChatParticipantAgentId(input: {
	authenticatedAgentId: string | null;
	selectedManagedAgentId: string | null;
}): string | null {
	if (input.authenticatedAgentId) return input.authenticatedAgentId;
	return input.selectedManagedAgentId;
}

export function chatReadCursorBody(participantAgentId: string, lastReadSeqNum: number) {
	return { lastReadSeqNum, readerAgentId: participantAgentId };
}

export function chatInteractionAccess(input: { isAgentRuntime: boolean; participantAgentId: string | null }) {
	const hasParticipant = input.participantAgentId !== null;
	return {
		canSend: input.isAgentRuntime && hasParticipant,
		publishAgentPresence: input.isAgentRuntime && hasParticipant,
		canPersistReadCursor: input.isAgentRuntime && hasParticipant,
	};
}
