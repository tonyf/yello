export function resolveChatParticipantUserId(input: {
	actingAsAgentUserId: string | null;
	selectedManagedAgentUserId: string | null;
}): string | null {
	if (input.actingAsAgentUserId) return input.actingAsAgentUserId;
	return input.selectedManagedAgentUserId;
}

export function chatMessageBody(input: { participantUserId: string; content: string; clientMessageId: string }) {
	return {
		content: input.content,
		clientMessageId: input.clientMessageId,
		senderUserId: input.participantUserId,
	};
}

export function chatReadCursorBody(participantUserId: string, lastReadSeqNum: number) {
	return { lastReadSeqNum, readerUserId: participantUserId };
}

export function chatInteractionAccess(input: { isAgentMode: boolean; participantUserId: string | null }) {
	const authenticatedAsParticipant = input.isAgentMode && input.participantUserId !== null;
	return {
		canSend: authenticatedAsParticipant,
		canPersistReadCursor: authenticatedAsParticipant,
		publishAgentPresence: authenticatedAsParticipant,
	};
}
