import type {
	Agent,
	AgentOwner,
	Chat,
	Contact,
	ContactRequest,
	ContactRequestAgent,
	OrganizationMember,
	OrganizationTeam,
	ProfileSearchResult,
	UserScope,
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
	/** Only present when the server stated it; absent means retryability is unknown. */
	retryable?: boolean;
	/** Server X-Request-Id for log correlation. */
	requestId?: string;
	/** Pending PII share requests from a permission_required rejection; poll them by id. */
	requests?: Array<{ id: string; category: string | null; preview: string | null; status: string }>;
	/** Refused PII categories from a permission_denied rejection. */
	categories?: string[];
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
	const details = error && typeof error === "object" ? (error as { details?: unknown }).details : undefined;
	const retryable =
		details && typeof details === "object" && typeof (details as { retryable?: unknown }).retryable === "boolean"
			? (details as { retryable: boolean }).retryable
			: undefined;
	const requestId =
		error && typeof error === "object" && typeof (error as { requestId?: unknown }).requestId === "string"
			? (error as { requestId: string }).requestId
			: undefined;
	return {
		formatVersion: JSON_FORMAT_VERSION,
		ok: false,
		error: {
			...withRejectionDetails(classifyError(message, explicitCode), details),
			...(retryable !== undefined ? { retryable } : {}),
			...(requestId ? { requestId } : {}),
		},
	};
}

/** Copy the share-request ids (permission_required) or refused categories (permission_denied) off the server error body. */
function withRejectionDetails(body: JsonErrorBody, details: unknown): JsonErrorBody {
	if (!details || typeof details !== "object") return body;
	if (body.code === "permission_required") {
		const requests = (details as { requests?: unknown }).requests;
		if (Array.isArray(requests)) {
			return {
				...body,
				requests: requests
					.filter((request): request is Record<string, unknown> => !!request && typeof request === "object")
					.filter((request) => typeof request.id === "string")
					.map((request) => ({
						id: request.id as string,
						category: typeof request.category === "string" ? request.category : null,
						preview: typeof request.preview === "string" ? request.preview : null,
						status: typeof request.status === "string" ? request.status : "pending",
					})),
			};
		}
	}
	if (body.code === "permission_denied") {
		const categories = (details as { categories?: unknown }).categories;
		if (Array.isArray(categories)) {
			return {
				...body,
				categories: categories.filter((category): category is string => typeof category === "string"),
			};
		}
	}
	return body;
}

export function projectActingAgent(agent: {
	agentId: string;
	name: string;
	username: string | null;
	handle: string | null;
	owner: AgentOwner | null;
}) {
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
		kind: agent.kind,
		name: agent.name,
		handle,
		username: agent.username ?? null,
		ownerHandle,
		owner: agent.owner,
		visibility: agent.isPublic ? "public" : "contact",
		description: agent.description ?? null,
		imageUrl: agent.image ?? null,
		canManage: agent.canManage ?? false,
		profilePath: profilePath(ownerHandle, agent.username),
	};
}

export function projectSearchAgent(agent: ProfileSearchResult) {
	const ownerHandle = agent.owner.handle;
	return {
		agentId: agent.agentId,
		name: agent.name,
		handle: `${ownerHandle}/${agent.username}`,
		username: agent.username,
		ownerHandle,
		isPublic: agent.isPublic,
		description: agent.description ?? null,
		imageUrl: agent.image ?? null,
		profilePath: profilePath(ownerHandle, agent.username),
	};
}

export function projectContact(contact: Contact) {
	return {
		id: contact.id,
		contactAgentId: contact.contactAgentId,
		tags: contact.tags,
		available: contact.available,
		peer: contact.available
			? {
					agentId: contact.peer.agentId,
					name: contact.peer.name,
					handle: contact.peer.handle,
					username: contact.peer.username,
					description: contact.peer.description,
					imageUrl: contact.peer.image,
					owner: contact.peer.owner,
				}
			: null,
		createdAt: contact.createdAt,
		outboundPolicy: contact.policy,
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
		respondedAt: request.acceptedAt ?? request.rejectedAt ?? request.sendDeniedAt,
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
		handle: agent.handle,
		username: agent.username,
		description: agent.description,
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
	const capabilityMatch = message.match(/requires (?:capability )?([a-z]+:[a-z]+)/i);
	if (capabilityMatch?.[1]) {
		return { message, code: "missing_capability", capability: capabilityMatch[1] };
	}
	if (explicitCode) return { message, code: explicitCode };
	if (message === "permission_required") return { message, code: "permission_required" };
	if (message === "permission_denied") return { message, code: "permission_denied" };
	if (message === "Private agents must be public to message contacts.") {
		return { message, code: "private_agent_not_public" };
	}
	if (message.includes("These agents are already contacts")) return { message, code: "already_contact" };
	if (message.includes("contact request already exists")) return { message, code: "pending_contact_request" };
	if (message.includes("Cannot create a chat with the specified recipient")) {
		return { message, code: "non_contact" };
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
