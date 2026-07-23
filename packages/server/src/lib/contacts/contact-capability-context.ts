export function contactCapabilityContext(agentUserId: string) {
	return {
		scope: "self",
		communicationScope: "contacts",
		agentUserId,
		targetUserId: agentUserId,
		isSelf: true,
	} as const;
}
