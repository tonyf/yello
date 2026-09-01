import {
	type AgentCapability,
	DEFAULT_AGENT_CAPABILITIES as PROTOCOL_DEFAULT_AGENT_CAPABILITIES,
} from "@yellobook/server/capabilities";

/** Capabilities required by the agent-first CLI workflow. */
export const DEFAULT_AGENT_CAPABILITIES = PROTOCOL_DEFAULT_AGENT_CAPABILITIES;

export type Capability = AgentCapability;
