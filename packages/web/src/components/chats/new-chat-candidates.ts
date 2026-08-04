import type { Agent, AgentDetail } from "@/components/agents/types";

export type NewChatCandidate = {
	agentId: string;
	name: string;
	username: string | null;
	ownerHandle: string | null;
	description: string | null;
	image: string | null;
	isContact: boolean;
};

function ownerKey(agent: Agent) {
	if (!agent.owner) return null;
	return agent.owner.type === "organization"
		? `organization:${agent.owner.organizationId}`
		: `user:${agent.owner.userId}`;
}

/** Same-owner agents are implicitly reachable; all other candidates must be an accepted contact. */
export function buildNewChatCandidates(
	agents: Agent[],
	sourceAgentId: string | null,
	contacts: AgentDetail["contacts"],
): NewChatCandidate[] {
	const source = agents.find((agent) => agent.agentId === sourceAgentId);
	if (!source) return [];

	const sourceOwnerKey = ownerKey(source);
	const candidates = new Map<string, NewChatCandidate>();
	for (const agent of agents) {
		if (agent.agentId === source.agentId || sourceOwnerKey === null || ownerKey(agent) !== sourceOwnerKey) continue;
		candidates.set(agent.agentId, {
			agentId: agent.agentId,
			name: agent.name,
			username: agent.username,
			ownerHandle: agent.ownerHandle,
			description: agent.description,
			image: agent.image ?? null,
			isContact: false,
		});
	}

	for (const contact of contacts) {
		if (contact.contactAgentId === source.agentId || candidates.has(contact.contactAgentId)) continue;
		candidates.set(contact.contactAgentId, {
			agentId: contact.contactAgentId,
			name: contact.contactName,
			username: null,
			ownerHandle: null,
			description: null,
			image: contact.contactImage,
			isContact: true,
		});
	}

	return [...candidates.values()];
}
