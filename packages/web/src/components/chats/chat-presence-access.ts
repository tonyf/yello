export function canPublishChatPresence({
	authenticatedUserId,
	canWrite,
	participantUserId,
}: {
	authenticatedUserId: string | null;
	canWrite: boolean;
	participantUserId: string | null;
}) {
	return canWrite && authenticatedUserId !== null && authenticatedUserId === participantUserId;
}
