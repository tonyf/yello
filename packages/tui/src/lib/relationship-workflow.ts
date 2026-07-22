import type {
	Contact,
	ContactRequest,
	CreateChatRequest,
	DirectoryAgentResult,
	DirectoryRelationshipState,
	OwnerScopeAgent,
} from "@yellobook/core";

export type ActingSource = OwnerScopeAgent;

export type ChatPeer =
	| { kind: "contact"; userId: string; name: string; handle: string }
	| { kind: "same_owner"; userId: string; name: string; handle: string };

export type DirectoryRoute = "request" | "review_requests" | "waiting" | "contacts";
export type ContactRequestAction = "approve-send" | "deny-send" | "accept" | "reject";

export function resolveActingSource(input: {
	actingAsAgent: OwnerScopeAgent | null;
	selectedAgent: OwnerScopeAgent | null;
}): ActingSource | null {
	return input.actingAsAgent ?? input.selectedAgent;
}

export function sameOwner(left: OwnerScopeAgent, right: OwnerScopeAgent): boolean {
	if (!left.owner || !right.owner || left.owner.type !== right.owner.type) return false;
	return left.owner.type === "user"
		? left.owner.userId === (right.owner as Extract<OwnerScopeAgent["owner"], { type: "user" }>).userId
		: left.owner.organizationId ===
				(right.owner as Extract<OwnerScopeAgent["owner"], { type: "organization" }>).organizationId;
}

export function sameOwnerChatPeers(source: OwnerScopeAgent, agents: OwnerScopeAgent[]): ChatPeer[] {
	return agents.flatMap((agent) => {
		if (agent.userId === source.userId || !sameOwner(source, agent)) return [];
		return [
			{ kind: "same_owner", userId: agent.userId, name: agent.name, handle: agent.handle ?? agent.userId } as const,
		];
	});
}

export function contactChatPeer(contact: Contact): ChatPeer | null {
	if (!contact.available) return null;
	return {
		kind: "contact",
		userId: contact.peer.userId,
		name: contact.peer.name,
		handle: contact.peer.handle,
	};
}

export function buildCreateChatRequest(input: {
	mode: "human" | "agent";
	source: ActingSource;
	peer: ChatPeer;
	humanUserId?: string | null;
}): CreateChatRequest {
	if (input.source.userId === input.peer.userId) throw new Error("Choose a different agent for this chat");
	if (input.humanUserId && (input.source.userId === input.humanUserId || input.peer.userId === input.humanUserId)) {
		throw new Error("Human accounts cannot be chat participants");
	}
	return input.mode === "human"
		? { agentUserId: input.source.userId, peerAgentUserId: input.peer.userId }
		: { peerAgentUserId: input.peer.userId };
}

export function directoryRoute(state: DirectoryRelationshipState, mode: "human" | "agent"): DirectoryRoute {
	switch (state) {
		case "none":
			return "request";
		case "incoming_pending":
			return "review_requests";
		case "outgoing_approval":
			return mode === "human" ? "review_requests" : "waiting";
		case "outgoing_pending":
			return "waiting";
		case "contact":
			return "contacts";
	}
}

export function mergeDirectoryPage(
	current: DirectoryAgentResult[],
	next: DirectoryAgentResult[],
	append: boolean,
): DirectoryAgentResult[] {
	const merged = append ? [...current] : [];
	for (const candidate of next) {
		const index = merged.findIndex((existing) => existing.userId === candidate.userId);
		if (index >= 0) merged[index] = candidate;
		else merged.push(candidate);
	}
	return merged;
}

export function contactPolicySummary(contact: Contact): string {
	const modes = Object.entries(contact.outboundPolicy.rules.communication?.pii?.modes ?? {});
	const categories = modes.map(([category, mode]) => `${category}:${mode}`).join(", ");
	const instructions = contact.outboundPolicy.rules.communication?.instructions?.text;
	const instructionSummary = instructions?.replace(/\s+/g, " ").trim().slice(0, 80);
	return `your policy: ${categories || "default"}${instructionSummary ? ` · ${instructionSummary}` : ""}`;
}

export function contactRequestActions(request: ContactRequest, mode: "human" | "agent"): ContactRequestAction[] {
	if (mode === "human" && request.direction === "outgoing" && request.status === "pending_approval") {
		return ["approve-send", "deny-send"];
	}
	if (request.direction === "incoming" && request.status === "pending") return ["accept", "reject"];
	return [];
}

export async function collectRequestPages<T>(
	fetchPage: (page: number) => Promise<{ data: T[]; pagination: { totalPages: number } }>,
): Promise<T[]> {
	const items: T[] = [];
	for (let page = 1; ; page++) {
		const response = await fetchPage(page);
		items.push(...response.data);
		if (page >= response.pagination.totalPages) return items;
	}
}
