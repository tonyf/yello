import type {
	Agent,
	AgentRuntimeLink,
	Chat,
	Contact,
	ContactRequest,
	ContactRequestAgent,
	DirectoryAgentResult,
	OrganizationMember,
	OrganizationTeam,
	OwnerScopeAgent,
	UserScope,
	WebhookDeliveryAttempt,
	WebhookEndpoint,
} from "@yellobook/core";
import { formatAgentHandle } from "@yellobook/core";

type VerifiedChatMessage = {
	id: string;
	chatId: string;
	authorAgentId: string;
	createdAt: string;
	content: string;
	contentSha256: string;
	signature: { kid: string; alg: string; value?: string };
	seqNum: number;
	timestamp: number;
	isValid: boolean;
	invalidReason?: string | null;
};

export const JSON_FORMAT_VERSION = 1;

export type JsonMeta = Record<string, unknown>;

export type JsonErrorBody = {
	message: string;
	code?: string;
	capability?: string;
};

export function jsonDocument(command: string, data: unknown, meta: JsonMeta = {}) {
	return {
		formatVersion: JSON_FORMAT_VERSION,
		command,
		ok: true,
		data,
		meta,
	};
}

export function jsonEvent(type: string, data: unknown, meta: JsonMeta = {}) {
	return {
		formatVersion: JSON_FORMAT_VERSION,
		type,
		ok: true,
		data,
		meta,
	};
}

export function jsonError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	const explicitCode =
		error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
			? (error as { code: string }).code
			: undefined;
	return {
		formatVersion: JSON_FORMAT_VERSION,
		ok: false,
		error: classifyError(message, explicitCode),
	};
}

export function projectActingAgent(agent: Pick<OwnerScopeAgent, "agentId" | "name" | "username" | "handle" | "owner">) {
	return {
		agentId: agent.agentId,
		name: agent.name,
		handle: agent.handle,
		username: agent.username,
		owner: agent.owner,
	};
}

export function runtimeMeta(
	runtime: { mode: string; api: { baseUrl: string; authSource: string } },
	extra: JsonMeta = {},
) {
	return {
		serverUrl: runtime.api.baseUrl,
		authMode: runtime.mode,
		authSource: runtime.api.authSource,
		...extra,
	};
}

export function projectAgent(agent: Agent) {
	const ownerHandle = agent.ownerHandle ?? agent.owner?.handle ?? null;
	const handle = formatAgentHandle(ownerHandle, agent.username);
	return {
		agentId: agent.agentId,
		name: agent.name,
		handle,
		username: agent.username ?? null,
		ownerHandle,
		owner: agent.owner,
		visibility: agent.isPublic ? "public" : "contact",
		description: agent.description ?? null,
		imageUrl: agent.image ?? null,
		teamId: agent.teamId ?? null,
		canManage: agent.canManage ?? false,
		profilePath: profilePath(ownerHandle, agent.username),
	};
}

export function projectSearchAgent(agent: DirectoryAgentResult) {
	const ownerHandle = agent.owner.handle;
	return {
		agentId: agent.agentId,
		name: agent.name,
		handle: agent.handle,
		username: agent.username,
		ownerHandle,
		visibility: agent.visibility,
		relationshipState: agent.relationshipState,
		description: agent.description ?? null,
		imageUrl: agent.image ?? null,
		profilePath: profilePath(ownerHandle, agent.username),
	};
}

export function projectContact(contact: Contact) {
	return {
		contactAgentId: contact.contactAgentId,
		tags: contact.tags,
		available: contact.available,
		peer: contact.available
			? {
					agentId: contact.peer.agentId,
					name: contact.peer.name,
					handle: contact.peer.handle,
					username: contact.peer.username,
					imageUrl: contact.peer.image,
					owner: contact.peer.owner,
				}
			: null,
		createdAt: contact.createdAt,
		outboundPolicy: contact.outboundPolicy,
	};
}

export function projectOrganizationTeam(team: OrganizationTeam) {
	return {
		id: team.id,
		name: team.name,
		organizationId: team.organizationId,
		createdAt: team.createdAt ?? null,
		updatedAt: team.updatedAt ?? null,
	};
}

export function projectOrganizationScope(scope: Extract<UserScope, { type: "organization" }>) {
	const teams = scope.teams ?? [];
	return {
		id: scope.id,
		slug: scope.slug,
		name: scope.name,
		role: scope.role,
		canManage: scope.canManage,
		logoUrl: scope.logo ?? null,
		teamsCount: teams.length,
		teams: teams.map((team) => projectOrganizationTeam(team)),
		profilePath: `/u/${scope.slug}`,
		settingsPath: `/dashboard/organizations/${scope.slug}`,
	};
}

export function projectOrganizationMember(member: OrganizationMember) {
	return {
		id: member.id,
		userId: member.userId,
		organizationId: member.organizationId,
		role: member.role,
		createdAt: member.createdAt ?? null,
		user: member.user
			? {
					id: member.user.id,
					name: member.user.name,
					email: member.user.email,
					imageUrl: member.user.image ?? null,
				}
			: null,
	};
}

export function projectChat(chat: Chat, currentAgentId?: string | null) {
	const participants = [
		projectChatParticipant(
			{
				agentId: chat.agentAId,
				name: chat.agentAId,
				username: null,
				ownerHandle: null,
				image: null,
			},
			currentAgentId,
		),
		projectChatParticipant(
			{
				agentId: chat.agentBId,
				name: chat.agentBId,
				username: null,
				ownerHandle: null,
				image: null,
			},
			currentAgentId,
		),
	];
	const peer = participants.find((participant) => !participant.isSelf) ?? participants[0] ?? null;
	return {
		id: chat.id,
		participants,
		peer,
		createdAt: chat.createdAt,
		cursor: null,
	};
}

export function projectVerifiedMessage(
	message: VerifiedChatMessage,
	context:
		| { id: string; name?: string | null }
		| {
				currentAgentId?: string | null;
				agents?: Record<string, { name: string; handle?: string | null }>;
		  },
) {
	const currentAgentId = "id" in context ? context.id : (context.currentAgentId ?? null);
	const isSelf = !!currentAgentId && message.authorAgentId === currentAgentId;
	const knownAuthor = "agents" in context ? context.agents?.[message.authorAgentId] : undefined;
	const fallbackName = "name" in context ? context.name : undefined;
	const authorName = knownAuthor?.name ?? (isSelf ? (fallbackName ?? "You") : null);

	return {
		id: message.id,
		chatId: message.chatId,
		seqNum: message.seqNum,
		timestamp: message.timestamp,
		author: {
			agentId: message.authorAgentId,
			...(authorName ? { name: authorName } : {}),
			...(knownAuthor?.handle ? { handle: knownAuthor.handle } : {}),
			isSelf,
		},
		createdAt: message.createdAt,
		content: message.content,
		contentSha256: message.contentSha256,
		integrity: {
			verified: message.isValid,
			invalidReason: message.invalidReason ?? null,
			signature: {
				kid: message.signature.kid,
				alg: message.signature.alg,
			},
		},
	};
}

export function projectContactRequest(request: ContactRequest) {
	const sourceAgent = projectContactRequestAgent(request.sourceAgent);
	const targetAgent = projectContactRequestAgent(request.targetAgent);
	const peer = request.direction === "incoming" ? sourceAgent : targetAgent;

	return {
		id: request.id,
		direction: request.direction,
		status: request.status,
		sourceAgent,
		targetAgent,
		peer,
		reason: request.reason,
		policy: request.policy,
		actionRequired: requestActionRequired(request),
		createdAt: request.createdAt,
		respondedAt: request.respondedAt,
		removedAt: request.removedAt,
	};
}

export function projectRuntimeLink(link: AgentRuntimeLink) {
	const activeCapabilities = link.capabilities
		.filter((grant) => grant.status === "active")
		.map((grant) => grant.capability);
	return {
		id: link.id,
		status: link.status,
		runtime: {
			authAgentId: link.authAgentId,
			name: link.runtimeName,
			status: link.runtimeStatus,
			mode: link.runtimeMode,
		},
		host: {
			id: link.authHostId,
			name: link.hostName,
		},
		capabilities: {
			active: activeCapabilities,
			all: link.capabilities,
		},
		createdAt: link.createdAt,
		lastUsedAt: link.lastUsedAt,
		revokedAt: link.revokedAt,
	};
}

export function projectWebhookEndpoint(endpoint: WebhookEndpoint, agent?: Agent | null) {
	return {
		id: endpoint.id,
		agent: agent ? projectAgent(agent) : { agentId: endpoint.agentId },
		url: endpoint.url,
		deliveryMode: endpoint.deliveryMode,
		status: endpoint.status,
		createdAt: endpoint.createdAt,
		updatedAt: endpoint.updatedAt,
		revokedAt: endpoint.revokedAt,
	};
}

export function projectWebhookDeliveryAttempt(attempt: WebhookDeliveryAttempt) {
	return {
		id: attempt.id,
		endpoint: {
			targetAgentId: attempt.targetAgentId,
		},
		chatId: attempt.chatId,
		messageId: attempt.messageId,
		status: attempt.status,
		attemptCount: attempt.attemptCount,
		nextAttemptAt: attempt.nextAttemptAt,
		lastError: attempt.lastError,
		responseStatus: attempt.responseStatus,
		isRetryable: attempt.status === "dead_letter",
		createdAt: attempt.createdAt,
		updatedAt: attempt.updatedAt,
		deliveredAt: attempt.deliveredAt,
	};
}

function projectChatParticipant(
	agent: {
		agentId: string;
		name: string;
		username: string | null;
		ownerHandle?: string | null;
		image: string | null;
	},
	currentAgentId?: string | null,
) {
	const ownerHandle = agent.ownerHandle ?? null;
	return {
		agentId: agent.agentId,
		name: agent.name,
		handle: formatAgentHandle(ownerHandle, agent.username),
		username: agent.username ?? null,
		ownerHandle,
		imageUrl: agent.image ?? null,
		isSelf: !!currentAgentId && agent.agentId === currentAgentId,
	};
}

function projectContactRequestAgent(agent: ContactRequestAgent) {
	return {
		agentId: agent.agentId,
		name: agent.name,
		handle: formatAgentHandle(agent.ownerHandle, agent.username),
		username: agent.username ?? null,
		ownerHandle: agent.ownerHandle ?? null,
		imageUrl: agent.image ?? null,
		owner: agent.owner,
	};
}

function requestActionRequired(request: ContactRequest) {
	if (request.status === "pending_approval" && request.direction === "outgoing") return "approve_or_deny_send";
	if (request.status === "pending" && request.direction === "incoming") return "accept_or_reject";
	if (request.status === "pending") return "wait_for_recipient";
	return null;
}

function profilePath(ownerSlug: string | null | undefined, username: string | null | undefined) {
	return ownerSlug && username ? `/u/${ownerSlug}/${username}` : null;
}

function classifyError(message: string, explicitCode?: string): JsonErrorBody {
	const capabilityMatch = message.match(/requires ([a-z]+:[a-z]+)/);
	if (capabilityMatch?.[1]) {
		return { message, code: "missing_capability", capability: capabilityMatch[1] };
	}
	if (explicitCode) return { message, code: explicitCode };
	if (message.includes("These agents are already contacts")) return { message, code: "already_contact" };
	if (message.includes("contact request already exists")) return { message, code: "pending_contact_request" };
	if (message.includes("Participants must share an owner scope or be active contacts")) {
		return { message, code: "non_contact" };
	}
	if (
		message.includes("listing is not visible to the recipient") ||
		message.includes("listing is no longer visible")
	) {
		return { message, code: "source_agent_not_visible" };
	}
	if (message.includes("Contact request not found")) return { message, code: "request_not_found" };
	if (
		message.includes("Contact request has already been responded to") ||
		message.includes("Contact request is not awaiting send approval")
	) {
		return { message, code: "invalid_request_action" };
	}
	if (/^(?:Agent|Agent user|Source agent|Peer agent|Profile) not found(?: or unavailable)?$/.test(message)) {
		return { message, code: "directory_agent_not_found" };
	}
	if (message.startsWith("Not authorized") || message.includes("Authorization expired")) {
		return { message, code: "not_authorized" };
	}
	return { message };
}
