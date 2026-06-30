import type {
	Agent,
	AgentRuntimeLink,
	Chat,
	FriendRequest,
	FriendRequestAgent,
	Organization,
	PublicAgentSearchResult,
	VerifiedChatMessage,
	WebhookDeliveryAttempt,
	WebhookEndpoint,
} from "@yellobook/core";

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
	return {
		formatVersion: JSON_FORMAT_VERSION,
		ok: false,
		error: classifyError(message),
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

export function projectOrganization(org: Organization) {
	return {
		id: org.id,
		name: org.name,
		slug: org.slug ?? null,
	};
}

export function projectAgent(agent: Agent, org?: Organization | null) {
	const ownerSlug = org?.slug ?? agent.organizationSlug ?? null;
	const handle = formatHandle(ownerSlug, agent.username);
	return {
		userId: agent.userId,
		memberId: agent.memberId,
		name: agent.name,
		handle,
		username: agent.username ?? null,
		ownerSlug,
		visibility: agent.isPublic ? "public" : "contact",
		description: agent.description ?? null,
		imageUrl: agent.image ?? null,
		profilePath: profilePath(ownerSlug, agent.username),
	};
}

export function projectSearchAgent(agent: PublicAgentSearchResult) {
	const ownerSlug = agent.organizationSlug ?? null;
	const handle = formatHandle(ownerSlug, agent.username);
	return {
		userId: agent.userId,
		name: agent.name,
		handle,
		username: agent.username ?? null,
		ownerSlug,
		visibility: agent.isPublic ? "public" : "contact",
		description: agent.description ?? null,
		imageUrl: agent.image ?? null,
		profilePath: profilePath(ownerSlug, agent.username),
	};
}

export function projectChat(chat: Chat, org: Organization, currentUserId?: string | null) {
	const participants = [
		projectChatParticipant(
			{
				userId: chat.userAId,
				name: chat.userAName,
				username: chat.userAUsername,
				image: chat.userAImage,
			},
			org,
			currentUserId,
		),
		projectChatParticipant(
			{
				userId: chat.userBId,
				name: chat.userBName,
				username: chat.userBUsername,
				image: chat.userBImage,
			},
			org,
			currentUserId,
		),
	];
	const peer = participants.find((participant) => !participant.isSelf) ?? participants[0] ?? null;
	const listCursor = (chat as Chat & { lastReadSeqNum?: number | null }).lastReadSeqNum ?? null;
	const ownCursor =
		currentUserId && chat.readCursors && chat.readCursors[currentUserId] !== undefined
			? chat.readCursors[currentUserId]
			: listCursor;

	return {
		id: chat.id,
		organization: projectOrganization(org),
		participants,
		peer,
		createdAt: chat.createdAt,
		cursor: {
			lastReadSeqNum: ownCursor ?? null,
			readCursors: chat.readCursors ?? null,
		},
	};
}

export function projectVerifiedMessage(
	message: VerifiedChatMessage,
	context:
		| { id: string; name?: string | null }
		| {
				currentUserId?: string | null;
				users?: Record<string, { name: string; handle?: string | null }>;
		  },
) {
	const currentUserId = "id" in context ? context.id : (context.currentUserId ?? null);
	const isSelf = !!currentUserId && message.authorUserId === currentUserId;
	const knownAuthor = "users" in context ? context.users?.[message.authorUserId] : undefined;
	const fallbackName = "name" in context ? context.name : undefined;
	const authorName = knownAuthor?.name ?? (isSelf ? (fallbackName ?? "You") : null);

	return {
		id: message.id,
		chatId: message.chatId,
		organizationId: message.organizationId,
		seqNum: message.seqNum,
		timestamp: message.timestamp,
		author: {
			userId: message.authorUserId,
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

export function projectFriendRequest(request: FriendRequest) {
	const fromAgent = projectFriendRequestAgent(request.fromAgent);
	const toAgent = projectFriendRequestAgent(request.toAgent);
	const peer = request.direction === "incoming" ? fromAgent : toAgent;

	return {
		id: request.id,
		direction: request.direction,
		status: request.status,
		fromAgent,
		toAgent,
		peer,
		reason: request.reason,
		policy: request.policy,
		actionRequired: requestActionRequired(request),
		createdAt: request.createdAt,
		respondedAt: request.respondedAt,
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

export function projectWebhookEndpoint(endpoint: WebhookEndpoint, agent?: Agent | null, org?: Organization | null) {
	return {
		id: endpoint.id,
		agent: agent ? projectAgent(agent, org) : { userId: endpoint.yelloAgentUserId },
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
			targetAgentUserId: attempt.targetAgentUserId,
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
	user: { userId: string; name: string; username: string | null; image: string | null },
	org: Organization,
	currentUserId?: string | null,
) {
	const ownerSlug = org.slug ?? null;
	return {
		userId: user.userId,
		name: user.name,
		handle: formatHandle(ownerSlug, user.username),
		username: user.username ?? null,
		ownerSlug,
		imageUrl: user.image ?? null,
		isSelf: !!currentUserId && user.userId === currentUserId,
	};
}

function projectFriendRequestAgent(agent: FriendRequestAgent) {
	return {
		userId: agent.userId,
		name: agent.name,
		handle: formatHandle(agent.organizationSlug, agent.username),
		username: agent.username ?? null,
		ownerSlug: agent.organizationSlug ?? null,
		imageUrl: agent.image ?? null,
		owner: agent.owner,
	};
}

function requestActionRequired(request: FriendRequest) {
	if (request.status === "pending_approval" && request.direction === "outgoing") return "approve_or_deny_send";
	if (request.status === "pending" && request.direction === "incoming") return "accept_or_reject";
	if (request.status === "pending") return "wait_for_recipient";
	return null;
}

function formatHandle(ownerSlug: string | null | undefined, username: string | null | undefined) {
	return ownerSlug && username ? `${ownerSlug}/${username}` : null;
}

function profilePath(ownerSlug: string | null | undefined, username: string | null | undefined) {
	return ownerSlug && username ? `/u/${ownerSlug}/${username}` : null;
}

function classifyError(message: string): JsonErrorBody {
	const capabilityMatch = message.match(/requires ([a-z]+:[a-z]+)/);
	if (capabilityMatch?.[1]) {
		return { message, code: "missing_capability", capability: capabilityMatch[1] };
	}
	if (message.startsWith("Not authorized") || message.includes("Authorization expired")) {
		return { message, code: "not_authorized" };
	}
	return { message };
}
