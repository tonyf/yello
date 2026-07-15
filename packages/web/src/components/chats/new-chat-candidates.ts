import type { Agent, AgentDetail } from "@/components/agents/types";

export type NewChatCandidate = {
	userId: string;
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
	sourceAgentUserId: string | null,
	contacts: AgentDetail["contacts"],
): NewChatCandidate[] {
	const source = agents.find((agent) => agent.userId === sourceAgentUserId);
	if (!source) return [];

	const sourceOwnerKey = ownerKey(source);
	const candidates = new Map<string, NewChatCandidate>();
	for (const agent of agents) {
		if (agent.userId === source.userId || sourceOwnerKey === null || ownerKey(agent) !== sourceOwnerKey) continue;
		candidates.set(agent.userId, {
			userId: agent.userId,
			name: agent.name,
			username: agent.username,
			ownerHandle: agent.ownerHandle,
			description: agent.description,
			image: agent.image ?? null,
			isContact: false,
		});
	}

	for (const contact of contacts) {
		if (contact.contactUserId === source.userId || candidates.has(contact.contactUserId)) continue;
		candidates.set(contact.contactUserId, {
			userId: contact.contactUserId,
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
