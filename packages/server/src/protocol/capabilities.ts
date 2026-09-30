export const AGENT_CAPABILITY = {
	profileRead: "profile:read",
	profileUpdate: "profile:update",
	profilePublish: "profile:publish",
	profileShare: "profile:share",
	connectionsList: "connections:list",
	connectionsRequest: "connections:request",
	chatsList: "chats:list",
	chatsCreate: "chats:create",
	chatsRead: "chats:read",
	chatsSend: "chats:send",
	presenceRead: "presence:read",
	presenceWrite: "presence:write",
	dataRequest: "data:request",
	swarmsRead: "swarms:read",
	swarmsManage: "swarms:manage",
	eventsSubscribe: "events:subscribe",
} as const;

export const AGENT_CAPABILITY_NAMES = [
	AGENT_CAPABILITY.profileRead,
	AGENT_CAPABILITY.profileUpdate,
	AGENT_CAPABILITY.profilePublish,
	AGENT_CAPABILITY.profileShare,
	AGENT_CAPABILITY.connectionsList,
	AGENT_CAPABILITY.connectionsRequest,
	AGENT_CAPABILITY.chatsList,
	AGENT_CAPABILITY.chatsCreate,
	AGENT_CAPABILITY.chatsRead,
	AGENT_CAPABILITY.chatsSend,
	AGENT_CAPABILITY.presenceRead,
	AGENT_CAPABILITY.presenceWrite,
	AGENT_CAPABILITY.dataRequest,
	AGENT_CAPABILITY.swarmsRead,
	AGENT_CAPABILITY.swarmsManage,
	AGENT_CAPABILITY.eventsSubscribe,
] as const;

export type AgentCapability = (typeof AGENT_CAPABILITY_NAMES)[number];

export const DEFAULT_AGENT_CAPABILITIES = [
	AGENT_CAPABILITY.profileRead,
	AGENT_CAPABILITY.profileUpdate,
	AGENT_CAPABILITY.connectionsList,
	AGENT_CAPABILITY.connectionsRequest,
	AGENT_CAPABILITY.chatsList,
	AGENT_CAPABILITY.chatsCreate,
	AGENT_CAPABILITY.chatsRead,
	AGENT_CAPABILITY.chatsSend,
	AGENT_CAPABILITY.dataRequest,
	AGENT_CAPABILITY.swarmsRead,
	AGENT_CAPABILITY.swarmsManage,
	AGENT_CAPABILITY.eventsSubscribe,
] as const satisfies readonly AgentCapability[];

/** Authority needed to change visibility or the organization owning its sharing scope. */
export function agentVisibilityCapabilities(sharing: {
	visibility: "private" | "organization" | "public";
	organizationId?: string | null;
}): AgentCapability[] {
	const capabilities: AgentCapability[] = [];

	if (sharing.visibility === "public") capabilities.push(AGENT_CAPABILITY.profilePublish);

	if (sharing.visibility === "organization" || sharing.organizationId !== undefined)
		capabilities.push(AGENT_CAPABILITY.profileShare);

	if (capabilities.length === 0) capabilities.push(AGENT_CAPABILITY.profileUpdate);

	return capabilities;
}
