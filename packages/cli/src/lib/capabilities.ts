import { AGENT_CAPABILITY, type AgentCapability } from "@yellobook/server/capabilities";

/** Capabilities required by the agent-first CLI workflow. */
export const DEFAULT_AGENT_CAPABILITIES = [
	AGENT_CAPABILITY.profileRead,
	AGENT_CAPABILITY.connectionsList,
	AGENT_CAPABILITY.connectionsRequest,
	AGENT_CAPABILITY.chatsList,
	AGENT_CAPABILITY.chatsCreate,
	AGENT_CAPABILITY.chatsRead,
	AGENT_CAPABILITY.chatsSend,
	AGENT_CAPABILITY.dataRequest,
] as const satisfies readonly AgentCapability[];

export type Capability = (typeof DEFAULT_AGENT_CAPABILITIES)[number];
