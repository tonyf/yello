import type {
	Contact,
	ContactRequest,
	ContactRequestDirection,
	DirectoryAgentResult,
	OwnerScopeAgent,
} from "@yellobook/core";
import type { AuthenticatedRuntime } from "./runtime";
import { formatAgentHandle } from "./runtime";

export type WorkflowErrorCode =
	| "missing_acting_agent"
	| "ambiguous_acting_agent"
	| "invalid_acting_agent"
	| "non_contact"
	| "already_contact"
	| "pending_contact_request"
	| "unavailable_contact"
	| "request_not_found"
	| "invalid_request_action"
	| "directory_agent_not_found";

export class WorkflowError extends Error {
	readonly code: WorkflowErrorCode;

	constructor(code: WorkflowErrorCode, message: string) {
		super(message);
		this.name = "WorkflowError";
		this.code = code;
	}
}

export type ActingAgent = {
	userId: string;
	name: string;
	username: string | null;
	handle: string | null;
	owner: OwnerScopeAgent["owner"];
};

export type RequestScope = {
	actingAgent: ActingAgent | null;
	agentUserId?: string;
};

export type ResolvedChatPeer = {
	peer: {
		userId: string;
		name: string;
		handle: string | null;
	};
	relationship: "contact" | "same_owner" | "contact_or_same_owner";
};

export function directAgentSelector(target: string): { kind: "user_id" | "handle"; value: string } {
	return target.includes("/") ? { kind: "handle", value: target } : { kind: "user_id", value: target };
}

function normalized(value: string) {
	return value.trim().toLowerCase();
}

function ownerKey(agent: Pick<OwnerScopeAgent, "owner"> | Pick<ActingAgent, "owner">) {
	if (agent.owner?.type === "user") return `user:${agent.owner.userId}`;
	if (agent.owner?.type === "organization") return `organization:${agent.owner.organizationId}`;
	return null;
}

function ownerAgentMatches(agent: OwnerScopeAgent, query: string, includeName = true) {
	const value = normalized(query);
	return (
		agent.userId === query ||
		agent.handle?.toLowerCase() === value ||
		(includeName && agent.name.trim().toLowerCase() === value)
	);
}

function contactMatches(contact: Contact, query: string) {
	const value = normalized(query);
	return contact.contactAgentUserId === query || (contact.available && contact.peer.handle.toLowerCase() === value);
}

function requestPeer(request: ContactRequest) {
	return request.direction === "incoming" ? request.sourceAgent : request.targetAgent;
}

function requestMatches(request: ContactRequest, query: string) {
	const peer = requestPeer(request);
	return (
		peer.userId === query || formatAgentHandle(peer.ownerHandle, peer.username)?.toLowerCase() === normalized(query)
	);
}

function directoryAgentMatches(agent: DirectoryAgentResult, query: string) {
	return agent.userId === query || agent.handle.toLowerCase() === normalized(query);
}

function asActingAgent(agent: OwnerScopeAgent): ActingAgent {
	return {
		userId: agent.userId,
		name: agent.name,
		username: agent.username,
		handle: agent.handle,
		owner: agent.owner,
	};
}

export function runtimeActingAgent(runtime: AuthenticatedRuntime): ActingAgent {
	const owner = runtime.agentOwner?.owner ?? null;
	const ownerHandle = runtime.agentOwner?.ownerHandle ?? owner?.handle ?? null;
	return {
		userId: runtime.user.id,
		name: runtime.user.name,
		username: runtime.user.username ?? null,
		handle: formatAgentHandle(ownerHandle, runtime.user.username),
		owner,
	};
}

export async function resolveActingAgent(runtime: AuthenticatedRuntime, requested?: string): Promise<ActingAgent> {
	if (runtime.mode === "agent") {
		if (requested) {
			throw new WorkflowError(
				"invalid_acting_agent",
				"Agent authentication is always scoped to itself; remove --as.",
			);
		}
		return runtimeActingAgent(runtime);
	}

	const manageable = (await runtime.api.listOwnerScopeAgents()).filter((agent) => agent.canManage);
	if (requested) {
		const matches = manageable.filter((agent) => ownerAgentMatches(agent, requested));
		if (matches.length === 1 && matches[0]) return asActingAgent(matches[0]);
		if (matches.length > 1) {
			throw new WorkflowError(
				"ambiguous_acting_agent",
				`More than one managed agent matches "${requested}"; pass its full handle or user ID to --as.`,
			);
		}
		throw new WorkflowError(
			"invalid_acting_agent",
			`Acting agent "${requested}" was not found among agents you manage.`,
		);
	}
	if (manageable.length === 1 && manageable[0]) return asActingAgent(manageable[0]);
	if (manageable.length === 0) {
		throw new WorkflowError(
			"missing_acting_agent",
			"No manageable agent is available. Create an agent or authenticate as an agent runtime.",
		);
	}
	throw new WorkflowError(
		"ambiguous_acting_agent",
		"More than one managed agent is available; pass --as <agent-handle-or-id>.",
	);
}

export async function resolveRequestScope(runtime: AuthenticatedRuntime, requested?: string): Promise<RequestScope> {
	if (runtime.mode === "agent") {
		if (requested) {
			throw new WorkflowError(
				"invalid_acting_agent",
				"Agent authentication is always scoped to itself; remove --as.",
			);
		}
		return { actingAgent: runtimeActingAgent(runtime) };
	}
	if (!requested) return { actingAgent: null };
	const actingAgent = await resolveActingAgent(runtime, requested);
	return { actingAgent, agentUserId: actingAgent.userId };
}

export async function listAllContacts(runtime: AuthenticatedRuntime, actingAgent: ActingAgent): Promise<Contact[]> {
	const contacts: Contact[] = [];
	let cursor: string | undefined;
	const seen = new Set<string>();
	for (;;) {
		const page = await runtime.api.listContacts({
			agentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
			cursor,
			limit: 100,
		});
		contacts.push(...page.data);
		if (!page.page.hasMore || !page.page.cursor) return contacts;
		if (seen.has(page.page.cursor)) throw new Error("Contacts pagination returned a repeated cursor");
		seen.add(page.page.cursor);
		cursor = page.page.cursor;
	}
}

export async function listAllContactRequests(
	runtime: AuthenticatedRuntime,
	scope: RequestScope,
	direction: ContactRequestDirection,
): Promise<ContactRequest[]> {
	const requests: ContactRequest[] = [];
	for (let page = 1; ; page += 1) {
		const response = await runtime.api.listContactRequestPage({
			direction,
			agentUserId: scope.agentUserId,
			page,
			pageSize: 100,
		});
		requests.push(...response.data);
		if (page >= response.pagination.totalPages) return requests;
	}
}

export async function findPendingRequest(
	runtime: AuthenticatedRuntime,
	actingAgent: ActingAgent,
	target: string,
): Promise<ContactRequest | null> {
	const scope: RequestScope = {
		actingAgent,
		agentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
	};
	const requests = (
		await Promise.all([
			listAllContactRequests(runtime, scope, "incoming"),
			listAllContactRequests(runtime, scope, "outgoing"),
		])
	).flat();
	return (
		requests.find(
			(request) =>
				(request.status === "pending" || request.status === "pending_approval") && requestMatches(request, target),
		) ?? null
	);
}

export async function resolveContact(
	runtime: AuthenticatedRuntime,
	actingAgent: ActingAgent,
	target: string,
): Promise<Contact> {
	const matches = (await listAllContacts(runtime, actingAgent)).filter((contact) => contactMatches(contact, target));
	if (matches.length === 1 && matches[0]) return matches[0];
	if (matches.length > 1) throw new Error(`More than one contact matches "${target}"; pass a full handle or user ID.`);
	const pending = await findPendingRequest(runtime, actingAgent, target);
	if (pending) {
		throw new WorkflowError(
			"pending_contact_request",
			`Contact request "${pending.id}" is ${pending.status}; wait for the required approval before continuing.`,
		);
	}
	throw new WorkflowError(
		"non_contact",
		`"${target}" is not an accepted contact of ${actingAgent.handle ?? actingAgent.name}.`,
	);
}

export async function resolveDirectoryTarget(
	runtime: AuthenticatedRuntime,
	actingAgent: ActingAgent,
	target: string,
): Promise<DirectoryAgentResult> {
	const scan = async (query?: string) => {
		let cursor: string | undefined;
		const seen = new Set<string>();
		for (;;) {
			const page = await runtime.api.searchDirectoryAgents({
				sourceAgentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				q: query,
				cursor,
				limit: 100,
			});
			const matches = page.data.filter((agent) => directoryAgentMatches(agent, target));
			if (matches.length === 1 && matches[0]) return matches[0];
			if (matches.length > 1) throw new Error(`More than one directory agent matches "${target}".`);
			if (!page.page.hasMore || !page.page.cursor) return null;
			if (seen.has(page.page.cursor)) throw new Error("Directory pagination returned a repeated cursor");
			seen.add(page.page.cursor);
			cursor = page.page.cursor;
		}
	};

	const indexedMatch = await scan(target);
	if (indexedMatch) return indexedMatch;
	// Directory full-text indexes are handle/profile-oriented and are not required to index opaque user IDs.
	// Fall back to an unfiltered cursor scan only for an exact ID selector (full handles always contain `/`).
	if (!target.includes("/")) {
		const idMatch = await scan();
		if (idMatch) return idMatch;
	}
	throw new WorkflowError(
		"directory_agent_not_found",
		`Directory agent "${target}" was not found or is not visible to ${actingAgent.handle ?? actingAgent.name}.`,
	);
}

function actionableRequestPriority(request: ContactRequest) {
	if (request.direction === "incoming" && request.status === "pending") return 2;
	if (request.direction === "outgoing" && request.status === "pending_approval") return 2;
	return 1;
}

export function dedupeContactRequests(requests: ContactRequest[]): ContactRequest[] {
	const deduped = new Map<string, ContactRequest>();
	for (const request of requests) {
		const current = deduped.get(request.id);
		if (!current || actionableRequestPriority(request) > actionableRequestPriority(current)) {
			deduped.set(request.id, request);
		}
	}
	return [...deduped.values()];
}

export function assertRequestableDirectoryTarget(agent: DirectoryAgentResult) {
	if (agent.relationshipState === "contact") {
		throw new WorkflowError("already_contact", `${agent.handle} is already an accepted contact.`);
	}
	if (
		agent.relationshipState === "incoming_pending" ||
		agent.relationshipState === "outgoing_pending" ||
		agent.relationshipState === "outgoing_approval"
	) {
		throw new WorkflowError(
			"pending_contact_request",
			`A contact request with ${agent.handle} is already ${agent.relationshipState.replaceAll("_", " ")}.`,
		);
	}
}

export async function resolveChatPeer(
	runtime: AuthenticatedRuntime,
	actingAgent: ActingAgent,
	target: string,
): Promise<ResolvedChatPeer> {
	const contacts = await listAllContacts(runtime, actingAgent);
	const contactMatchesTarget = contacts.filter((contact) => contactMatches(contact, target));
	if (contactMatchesTarget.length > 1) {
		throw new Error(`More than one contact matches "${target}"; pass a full handle or user ID.`);
	}
	const contact = contactMatchesTarget[0];
	if (contact) {
		if (!contact.available) {
			throw new WorkflowError("unavailable_contact", `Contact "${target}" is currently unavailable.`);
		}
		return {
			peer: { userId: contact.peer.userId, name: contact.peer.name, handle: contact.peer.handle },
			relationship: "contact",
		};
	}

	const inventory = await runtime.api.listOwnerScopeAgents();
	const matches = inventory.filter((agent) => agent.userId !== actingAgent.userId && ownerAgentMatches(agent, target));
	if (matches.length > 1) {
		throw new Error(`More than one owner-scope agent matches "${target}"; pass a full handle or user ID.`);
	}
	const peer = matches[0];
	if (peer && ownerKey(peer) && ownerKey(peer) === ownerKey(actingAgent)) {
		return {
			peer: { userId: peer.userId, name: peer.name, handle: peer.handle },
			relationship: "same_owner",
		};
	}

	const pending = await findPendingRequest(runtime, actingAgent, target);
	if (pending) {
		throw new WorkflowError(
			"pending_contact_request",
			`Contact request "${pending.id}" is ${pending.status}; chat creation must wait for acceptance.`,
		);
	}
	throw new WorkflowError(
		"non_contact",
		`"${target}" is neither an accepted contact nor a same-owner agent of ${actingAgent.handle ?? actingAgent.name}.`,
	);
}

export async function findContactRequestById(
	runtime: AuthenticatedRuntime,
	scope: RequestScope,
	requestId: string,
): Promise<ContactRequest> {
	const requests = (
		await Promise.all([
			listAllContactRequests(runtime, scope, "incoming"),
			listAllContactRequests(runtime, scope, "outgoing"),
		])
	).flat();
	const request = requests.find((candidate) => candidate.id === requestId);
	if (!request) {
		throw new WorkflowError("request_not_found", `Contact request "${requestId}" was not found in this scope.`);
	}
	return request;
}

/**
 * Reload a request through the same agent and direction that selected it.
 * Aggregate human views can contain both sides when one owner manages both
 * agents; after a transition their dedupe priority can flip to the opposite
 * side and turn the projected peer into the acting agent itself.
 */
export async function refreshContactRequestPerspective(
	runtime: AuthenticatedRuntime,
	request: ContactRequest,
): Promise<ContactRequest> {
	const agentUserId = request.direction === "outgoing" ? request.sourceAgent.userId : request.targetAgent.userId;
	const requests = await listAllContactRequests(runtime, { actingAgent: null, agentUserId }, request.direction);
	const refreshed = requests.find((candidate) => candidate.id === request.id);
	if (!refreshed) {
		throw new WorkflowError(
			"request_not_found",
			`Contact request "${request.id}" was not found in its original ${request.direction} scope.`,
		);
	}
	return refreshed;
}

export function assertContactRequestAction(
	request: ContactRequest,
	action: "accept" | "reject" | "approve-send" | "deny-send",
) {
	const recipientAction = action === "accept" || action === "reject";
	const valid = recipientAction
		? request.direction === "incoming" && request.status === "pending"
		: request.direction === "outgoing" && request.status === "pending_approval";
	if (!valid) {
		throw new WorkflowError(
			"invalid_request_action",
			`Cannot ${action} ${request.direction} contact request "${request.id}" while it is ${request.status}.`,
		);
	}
}

export function requestActingAgent(
	runtime: AuthenticatedRuntime,
	scope: RequestScope,
	request: ContactRequest,
	action?: "accept" | "reject" | "approve-send" | "deny-send",
): ActingAgent {
	if (scope.actingAgent) return scope.actingAgent;
	if (runtime.mode === "agent") return runtimeActingAgent(runtime);
	const sourceAction = action === "approve-send" || action === "deny-send";
	const agent = sourceAction
		? request.sourceAgent
		: action
			? request.targetAgent
			: request.direction === "incoming"
				? request.targetAgent
				: request.sourceAgent;
	return {
		userId: agent.userId,
		name: agent.name,
		username: agent.username,
		handle: formatAgentHandle(agent.ownerHandle, agent.username),
		owner: null,
	};
}

export function contactRequestPeer(request: ContactRequest) {
	const peer = requestPeer(request);
	return {
		userId: peer.userId,
		name: peer.name,
		handle: formatAgentHandle(peer.ownerHandle, peer.username),
	};
}
