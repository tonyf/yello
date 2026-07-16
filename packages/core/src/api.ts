/**
 * HTTP client for the Yello server API.
 * Uses Bearer token auth from the device authorization flow.
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import {
	type CreateChatRequest,
	DEFAULT_AGENT_CAPABILITIES,
	type PaginatedResponse,
	type ContactRequest as SharedContactRequest,
	type ContactRequestAgent as SharedContactRequestAgent,
	type ContactRequestDirection as SharedContactRequestDirection,
	type ContactRequestStatus as SharedContactRequestStatus,
	type YelloAgentCapability,
} from "./contracts";
import type { PiiModes } from "./privacy-filter";

export type { CreateChatRequest, PaginatedResponse, YelloAgentCapability } from "./contracts";
export { DEFAULT_AGENT_CAPABILITIES, YELLO_AGENT_CAPABILITIES } from "./contracts";

// Lazy so YELLO_CONFIG_DIR (tests, isolated agent runtimes) is honored at call time,
// matching chat-offsets.ts.
function tokenDir() {
	return process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello");
}
function sessionFile() {
	return join(tokenDir(), "session.json");
}
function agentAuthDir() {
	return join(tokenDir(), "agent-auth");
}
function hostFile() {
	return join(agentAuthDir(), "host.json");
}
function agentsDir() {
	return join(agentAuthDir(), "agents");
}
export const AGENT_API_KEY_ENV = "YELLO_API_KEY";
export const AUTH_TOKEN_ENV = AGENT_API_KEY_ENV;

type ApiRequestInit = RequestInit & {
	capability?: YelloAgentCapability;
	capabilities?: readonly YelloAgentCapability[];
};

type BunRequestInit = RequestInit & {
	tls?: {
		ca?: Blob[];
		rejectUnauthorized?: boolean;
	};
};

export type Session = {
	user: {
		id: string;
		name: string;
		email: string;
		role: string;
		username?: string | null;
		image: string | null;
	};
	session: {
		id: string;
		token: string;
	};
};

export type Organization = {
	id: string;
	name: string;
	slug: string | null;
	logo?: string | null;
	createdAt?: string;
	updatedAt?: string | null;
};

export type OrganizationMember = {
	id: string;
	userId: string;
	organizationId: string;
	role: string;
	createdAt?: string;
	user?: {
		id: string;
		name: string;
		email: string;
		image?: string | null;
	};
};

export type OrganizationMembersResponse = {
	members: OrganizationMember[];
	total: number;
};

export type OrganizationInvitation = {
	id: string;
	email: string;
	role: string;
	organizationId: string;
	inviterId: string;
	status: string;
	expiresAt?: string;
	createdAt?: string;
	teamId?: string | null;
};

export type OrganizationInvitationRole = "member" | "admin" | "owner";

export type OrganizationTeam = {
	id: string;
	name: string;
	organizationId: string;
	createdAt?: string;
	updatedAt?: string | null;
};

export type AgentOwner =
	| {
			type: "user";
			userId: string;
			name: string;
			username: string | null;
			image: string | null;
			handle?: string;
	  }
	| {
			type: "organization";
			organizationId: string;
			name: string;
			slug: string;
			logo: string | null;
			handle?: string;
	  };

export function formatAgentHandle(
	ownerHandle: string | null | undefined,
	username: string | null | undefined,
): string | null {
	return ownerHandle && username ? `${ownerHandle}/${username}` : null;
}

export type UserScope =
	| { type: "personal" }
	| {
			type: "organization";
			id: string;
			slug: string;
			name: string;
			logo: string | null;
			role: string;
			canManage: boolean;
			teams?: OrganizationTeam[];
	  };

export type UserScopesResponse = {
	scopes: UserScope[];
};

export type StoredHumanSession = {
	version: 1;
	token: string;
	user?: Session["user"];
	serverUrl?: string;
	createdAt: string;
	updatedAt: string;
};

export type Agent = {
	userId: string;
	name: string;
	role?: string;
	createdAt?: string;
	joinedAt?: string;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	owner: (AgentOwner & { handle?: string }) | null;
	ownerHandle: string | null;
	handle: string | null;
	isPublic: boolean | null;
	image?: string | null;
	teamId?: string | null;
	canManage?: boolean;
	callerRelation?: "managed" | "self" | "same_owner";
};

export type PublicAgentSearchResult = {
	userId: string;
	name: string;
	username: string | null;
	ownerHandle: string | null;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
};

export type AgentSearchPagination =
	| {
			page: number;
			pageSize: number;
			total: number;
			totalPages: number;
	  }
	| {
			mode: "cursor";
			pageSize: number;
			hasMore: boolean;
			cursor: string | null;
	  };

export type AgentSearchResponse = {
	data: PublicAgentSearchResult[];
	pagination: AgentSearchPagination;
};

export type SearchAgentsOptions = {
	q?: string;
	page?: number;
	pageSize?: number;
	sourceAgentUserId?: string;
	cursor?: string;
};

type DirectoryCompatResponse = {
	data: Array<{
		userId: string;
		name: string;
		username: string | null;
		description: string | null;
		image: string | null;
		owner: { handle: string };
		visibility: "public" | "organization_grant";
	}>;
	cursor: string | null;
	hasMore: boolean;
};

export type ContactPolicy = {
	version: 2;
	rules?: {
		communication?: {
			pii?: {
				modes: PiiModes;
			};
			instructions?: {
				mode: "review";
				text: string;
			};
		};
	};
};

export type AgentContact = {
	contactId: string;
	contactUserId: string;
	contactName: string;
	contactImage: string | null;
	policy: ContactPolicy;
	addedAt: string;
};

export type ContactRequestStatus = SharedContactRequestStatus;
export type ContactRequestDirection = SharedContactRequestDirection;
export type ContactRequestAgent = SharedContactRequestAgent;
export type ContactRequest = SharedContactRequest;

export type CreateContactRequestOptions = {
	sourceAgentUserId?: string;
	targetAgentUserId?: string;
	targetAgentHandle?: string;
	reason?: string;
	policy?: ContactPolicy;
};

export type ListContactRequestsOptions = {
	agentUserId?: string;
	direction?: ContactRequestDirection;
};

export type CreatedContactRequest = {
	id: string;
	sourceAgentUserId: string;
	targetAgentUserId: string;
	reason: string | null;
	policy: ContactPolicy;
	status: ContactRequestStatus;
	createdAt: string;
	sendApprovedAt: string | null;
};

export type Profile =
	| {
			type: "user";
			name: string;
			username: string | null;
			image: string | null;
			memberSince: string;
	  }
	| {
			type: "organization";
			name: string;
			slug: string;
			logo: string | null;
			memberSince: string;
	  };

export type ProfileResponse = {
	profile: Profile;
	agents: PublicAgentSearchResult[];
};

export type AgentProfile = {
	userId: string;
	name: string;
	username: string | null;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
	memberSince: string;
};

export type AgentProfileResponse = {
	agent: AgentProfile;
	owner: AgentOwner & { handle: string };
	viewer: {
		canManage: boolean;
		sharedWithViewerOrg: boolean;
	};
};

export type Chat = {
	id: string;
	userAId: string;
	userBId: string;
	createdAt: string;
	userAName: string;
	userAImage: string | null;
	userAUsername: string | null;
	userAOwnerHandle?: string | null;
	userBName: string;
	userBImage: string | null;
	userBUsername: string | null;
	userBOwnerHandle?: string | null;
	readCursors?: Record<string, number>;
};

export type ChatPiiReveal = {
	id: string;
	category: string;
	value: string | null;
	revokedAt: string | null;
};

export type ChatPiiRevealsResponse = {
	chatId: string;
	reveals: ChatPiiReveal[];
};

export type ChatPermissions = {
	chatId: string;
	senderUserId: string;
	recipientUserId: string;
	modes: PiiModes;
	policy: unknown;
	grants: Array<{ id: string; category: string; valueHash: string; createdAt: string }>;
	requests: Array<{
		id: string;
		kind: string;
		category: string | null;
		preview: string | null;
		context: string | null;
		status: string;
		createdAt: string;
		decidedAt: string | null;
		expiresAt: string | null;
	}>;
};

export type ChatMessageRecord = {
	v: 1;
	id: string;
	chatId: string;
	authorUserId: string;
	createdAt: string;
	content: string;
	contentSha256: string;
	signature: {
		kid: string;
		alg: "ES256";
		value: string;
	};
};

export type ChatAppendPosition = {
	seq_num: number;
	timestamp: number;
};

export type SendChatMessageResult = {
	message: ChatMessageRecord;
	webhookDelivery?: {
		enqueued: number;
		error?: string;
	};
	append: {
		start: ChatAppendPosition;
		end: ChatAppendPosition;
		tail: ChatAppendPosition;
	};
};

export type WebhookEndpoint = {
	id: string;
	yelloAgentUserId: string;
	url: string;
	deliveryMode: "webhook";
	status: "active" | "revoked" | string;
	createdAt: string;
	updatedAt: string;
	revokedAt: string | null;
};

export type CreatedWebhookEndpoint = WebhookEndpoint & {
	signingSecret: string;
};

export type RotatedWebhookEndpointSecret = {
	id: string;
	signingSecret: string;
	updatedAt: string;
};

/** Billing summary for a personal or organization scope. */
export type BillingSummary = {
	scope: { type: "personal" } | { type: "organization"; organizationId: string };
	/** Whether billing is configured; false ⇒ all limits are unlimited. */
	enabled: boolean;
	/** False when configured but the live Autumn read failed (outage) ⇒ summary fields are not reliable. */
	available: boolean;
	/** The account's active (non-add-on) plan. */
	plan: { id: string; name: string | null } | null;
	/** Live-agent allowance and usage. */
	agents: { used: number; granted: number; remaining: number; unlimited: boolean } | null;
	/** Whether the plan includes webhook endpoints. */
	webhooks: boolean;
};

export type WebhookDeliveryAttempt = {
	id: string;
	chatId: string;
	messageId: string;
	targetAgentUserId: string;
	status: "pending" | "failed" | "delivered" | "dead_letter" | string;
	attemptCount: number;
	nextAttemptAt: string;
	lastError: string | null;
	responseStatus: number | null;
	createdAt: string;
	updatedAt: string;
	deliveredAt: string | null;
};

export type ChatPresenceState = "active" | "background" | "idle";
export type ChatPresenceKind = "web" | "agent";
export type PresencePublicStatus = "online" | "offline" | "unknown";
export type PresenceChatStatus = "active_in_chat" | "online_elsewhere" | "offline" | "unknown";

export type ChatPresenceParticipant = {
	userId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
	kind: ChatPresenceKind | null;
	chatStatus?: PresenceChatStatus;
	/** @deprecated Presence v2 intentionally does not expose peer connection counts. */
	connectionCount?: number;
	/** @deprecated Presence v2 has no durable last-seen history. */
	lastSeenAt: string | null;
};

export type ChatPresence = {
	chatId: string;
	expiresInSeconds: number;
	available?: boolean;
	asOf?: string;
	participants: ChatPresenceParticipant[];
};

export type PresenceSnapshot = {
	userId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
	kind: ChatPresenceKind | null;
	chatStatus?: PresenceChatStatus;
};

export type PresenceSnapshotResponse = {
	available: boolean;
	asOf: string;
	chatId: string | null;
	snapshots: PresenceSnapshot[];
};

export type PresenceSession = {
	sessionId: string;
	token: string;
	expiresAt: string;
	ttlSeconds: number;
	heartbeatIntervalSeconds: number;
};

export type RenewPresenceSessionResult = {
	token: string | null;
	expiresAt: string | null;
};

export type PresenceStreamEvent =
	| {
			event: "presence-initial" | "presence" | "presence-reconcile";
			data: PresenceSnapshotResponse;
	  }
	| {
			event: "presence-degraded" | "presence-recovered";
			data: { available: boolean; asOf?: string; error?: string };
	  }
	| {
			event: "presence-revoked";
			data: { userIds: string[]; chatId: string | null };
	  };

export type S2ChatAccess = {
	basin: string;
	endpoint: string;
	stream: string;
	accessToken: string;
	expiresAt: string;
	mode: "read";
	verificationJwk: CryptoJsonWebKey;
};

export type CryptoJsonWebKey = {
	kty?: string;
	kid?: string;
	alg?: string;
	crv?: string;
	x?: string;
	y?: string;
	d?: string;
	[key: string]: unknown;
};

export type DeviceCodeResponse = {
	device_code: string;
	user_code: string;
	verification_uri: string;
	verification_uri_complete: string;
	expires_in: number;
	interval: number;
};

export type DeviceTokenResponse = {
	access_token?: string;
	token_type?: string;
	error?: string;
	error_description?: string;
};

export type AgentAuthHost = {
	version: 1;
	hostPrivateJwk: CryptoJsonWebKey;
	hostPublicJwk: CryptoJsonWebKey;
	hostKid: string;
	hostName: string;
	createdAt: string;
};

export type AgentAuthConnection = {
	version: 1;
	baseUrl: string;
	issuer: string;
	authAgentId: string;
	authHostId: string;
	name: string;
	agentPrivateJwk: CryptoJsonWebKey;
	agentPublicJwk: CryptoJsonWebKey;
	agentKid: string;
	hostKid: string;
	grantedCapabilities: string[];
	linkedYelloAgentUserId?: string;
	yelloAgentMemberId?: string;
	ownerType?: AgentOwner["type"];
	ownerHandle?: string | null;
	ownerName?: string | null;
	runtimeLinkId?: string;
	createdAt: string;
	updatedAt: string;
};

export type AgentRuntimeRegisterResponse = {
	agent_id: string;
	host_id: string;
	name: string;
	status: string;
	mode: string;
	agent_capability_grants: Array<{ capability: string; status: string }>;
	approval?: {
		method: string;
		device_code?: string;
		verification_uri?: string;
		verification_uri_complete?: string;
		user_code?: string;
		expires_in?: number;
		interval?: number;
	};
};

export type AgentRuntimeStatusResponse = {
	agent_id: string;
	name: string;
	host_id: string;
	status: string;
	mode: string;
	agent_capability_grants: Array<{ capability: string; status: string }>;
	user_id?: string | null;
};

export type CurrentAgentRuntimeResponse = {
	runtimeLinkId: string;
	authAgentId: string;
	authHostId: string;
	yelloAgentUserId: string;
	yelloAgentMemberId?: string;
	owner: AgentOwner;
	ownerHandle: string;
	grantedCapabilities: string[];
};

export type AgentRuntimeLink = {
	id: string;
	status: "active" | "revoked" | string;
	createdAt: string;
	revokedAt: string | null;
	authAgentId: string;
	authHostId: string;
	runtimeName: string;
	runtimeStatus: string;
	runtimeMode: string;
	lastUsedAt: string | null;
	hostName: string;
	capabilities: Array<{ capability: string; status: string }>;
};

function readJsonFile<T>(path: string): T | null {
	try {
		if (!existsSync(path)) return null;
		return JSON.parse(readFileSync(path, "utf-8")) as T;
	} catch {
		return null;
	}
}

function writeJsonFile(path: string, data: unknown) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	try {
		chmodSync(dirname(path), 0o700);
	} catch {
		/* ignore */
	}
	writeFileSync(path, JSON.stringify(data, null, 2), { encoding: "utf-8", mode: 0o600 });
	try {
		chmodSync(path, 0o600);
	} catch {
		/* ignore */
	}
}

function loadHumanSession(): StoredHumanSession | null {
	const session = readJsonFile<StoredHumanSession>(sessionFile());
	if (!session?.token) return null;
	return session;
}

function saveHumanSession(session: StoredHumanSession) {
	writeJsonFile(sessionFile(), session);
}

function clearHumanSession() {
	try {
		if (existsSync(sessionFile())) unlinkSync(sessionFile());
	} catch {
		/* ignore */
	}
}

function resolveStoredToken() {
	const envToken = process.env[AGENT_API_KEY_ENV]?.trim();
	if (envToken) {
		return {
			token: envToken,
			source: "env" as const,
			session: null,
		};
	}

	const session = loadHumanSession();
	return {
		token: session?.token ?? null,
		source: session?.token ? ("file" as const) : ("none" as const),
		session,
	};
}

function agentPath(agentId: string) {
	return join(agentsDir(), `${agentId}.json`);
}

export function loadAgentAuthHost(): AgentAuthHost | null {
	return readJsonFile<AgentAuthHost>(hostFile());
}

export function saveAgentAuthHost(host: AgentAuthHost) {
	writeJsonFile(hostFile(), host);
}

export function loadAgentConnection(agentId?: string): AgentAuthConnection | null {
	if (agentId) return readJsonFile<AgentAuthConnection>(agentPath(agentId));
	try {
		if (!existsSync(agentsDir())) return null;
		const [first] = readdirSync(agentsDir())
			.filter((file) => file.endsWith(".json"))
			.sort();
		return first ? readJsonFile<AgentAuthConnection>(join(agentsDir(), first)) : null;
	} catch {
		return null;
	}
}

export function listAgentConnections(): AgentAuthConnection[] {
	try {
		if (!existsSync(agentsDir())) return [];
		return readdirSync(agentsDir())
			.filter((file) => file.endsWith(".json"))
			.sort()
			.flatMap((file) => {
				const connection = readJsonFile<AgentAuthConnection>(join(agentsDir(), file));
				return connection ? [connection] : [];
			});
	} catch {
		return [];
	}
}

export function saveAgentConnection(connection: AgentAuthConnection) {
	writeJsonFile(agentPath(connection.authAgentId), connection);
}

export function clearAgentConnection(agentId?: string) {
	try {
		if (agentId) {
			const path = agentPath(agentId);
			if (existsSync(path)) unlinkSync(path);
			return;
		}
		const connection = loadAgentConnection();
		if (connection) clearAgentConnection(connection.authAgentId);
	} catch {
		/* ignore */
	}
}

async function createEd25519JwkPair() {
	const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
	const publicJwk = (await exportJWK(publicKey)) as CryptoJsonWebKey;
	const privateJwk = (await exportJWK(privateKey)) as CryptoJsonWebKey;
	const kid = await calculateJwkThumbprint(publicJwk, "sha256");
	publicJwk.kid = kid;
	privateJwk.kid = kid;
	publicJwk.alg = "EdDSA";
	privateJwk.alg = "EdDSA";
	return { publicJwk, privateJwk, kid };
}

export async function getOrCreateAgentAuthHost(hostName = "Yello CLI"): Promise<AgentAuthHost> {
	const existing = loadAgentAuthHost();
	if (existing) return existing;

	const keypair = await createEd25519JwkPair();
	const host: AgentAuthHost = {
		version: 1,
		hostPrivateJwk: keypair.privateJwk,
		hostPublicJwk: keypair.publicJwk,
		hostKid: keypair.kid,
		hostName,
		createdAt: new Date().toISOString(),
	};
	saveAgentAuthHost(host);
	return host;
}

export async function createAgentKeypair() {
	return createEd25519JwkPair();
}

async function signJwt(input: {
	privateJwk: CryptoJsonWebKey;
	kid: string;
	typ: "host+jwt" | "agent+jwt";
	claims: Record<string, unknown>;
	expiresInSeconds?: number;
}) {
	const key = await importJWK(input.privateJwk, "EdDSA");
	const now = Math.floor(Date.now() / 1000);
	return new SignJWT(input.claims)
		.setProtectedHeader({ alg: "EdDSA", typ: input.typ, kid: input.kid })
		.setIssuedAt(now)
		.setExpirationTime(now + (input.expiresInSeconds ?? 60))
		.setJti(crypto.randomUUID())
		.sign(key);
}

export async function signHostJwt(input: { host: AgentAuthHost; audience: string; agentPublicJwk?: CryptoJsonWebKey }) {
	return signJwt({
		privateJwk: input.host.hostPrivateJwk,
		kid: input.host.hostKid,
		typ: "host+jwt",
		claims: {
			iss: input.host.hostKid,
			aud: input.audience,
			host_public_key: input.host.hostPublicJwk,
			host_name: input.host.hostName,
			...(input.agentPublicJwk ? { agent_public_key: input.agentPublicJwk } : {}),
		},
	});
}

export async function signAgentJwt(input: {
	connection: AgentAuthConnection;
	audience: string;
	capability?: YelloAgentCapability;
	capabilities?: readonly YelloAgentCapability[];
}) {
	const capabilities = input.capabilities ?? (input.capability ? [input.capability] : undefined);
	return signJwt({
		privateJwk: input.connection.agentPrivateJwk,
		kid: input.connection.agentKid,
		typ: "agent+jwt",
		claims: {
			iss: input.connection.authHostId,
			sub: input.connection.authAgentId,
			aud: input.audience,
			...(capabilities ? { capabilities } : {}),
		},
	});
}

type ApiClientOptions = {
	auth?: "human" | "agent";
	agentId?: string;
};

function shouldUseLocalTlsOptions(baseUrl: string) {
	if (!baseUrl.startsWith("https://")) return null;

	let hostname: string;
	try {
		hostname = new URL(baseUrl).hostname;
	} catch {
		return null;
	}

	if (!hostname.endsWith(".localhost")) return null;
	return true;
}

function getPortlessCaPath() {
	const caPath = join(process.env.PORTLESS_STATE_DIR ?? join(homedir(), ".portless"), "ca.pem");
	return existsSync(caPath) ? caPath : null;
}

function unwrapData<T>(result: T | { data?: T }): T {
	if (result && typeof result === "object" && "data" in result) {
		return (result as { data?: T }).data as T;
	}
	return result as T;
}

/** Error thrown by the API client for non-2xx responses, carrying the HTTP status
 *  so callers can branch on it (e.g. 402 for plan limits). */
export class ApiError extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = "ApiError";
		this.status = status;
	}
}

function parsePresenceStreamBlock(block: string): PresenceStreamEvent | null {
	let eventName = "";
	const dataLines: string[] = [];
	for (const line of block.split("\n")) {
		if (line.startsWith(":")) continue;
		if (line.startsWith("event:")) eventName = line.slice("event:".length).trim();
		if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart());
	}
	if (!eventName || dataLines.length === 0) return null;
	if (
		eventName !== "presence-initial" &&
		eventName !== "presence" &&
		eventName !== "presence-reconcile" &&
		eventName !== "presence-degraded" &&
		eventName !== "presence-recovered" &&
		eventName !== "presence-revoked"
	) {
		return null;
	}
	try {
		return { event: eventName, data: JSON.parse(dataLines.join("\n")) } as PresenceStreamEvent;
	} catch {
		return null;
	}
}

export function createApiClient(baseUrl: string, clientOptions: ApiClientOptions = {}) {
	const storedToken = resolveStoredToken();
	let accessToken: string | null = storedToken.token;
	let authSource: "env" | "file" | "memory" | "none" = storedToken.source;
	let humanSession: StoredHumanSession | null = storedToken.session;
	let agentConnection: AgentAuthConnection | null =
		clientOptions.auth === "agent" ? loadAgentConnection(clientOptions.agentId) : null;
	const shouldUseLocalTls = shouldUseLocalTlsOptions(baseUrl);
	const portlessCaPath = getPortlessCaPath();

	function requestInit(init: RequestInit): RequestInit {
		if (!shouldUseLocalTls || typeof Bun === "undefined") return init;
		return {
			...init,
			tls: {
				...(portlessCaPath ? { ca: [Bun.file(portlessCaPath)] } : {}),
				rejectUnauthorized: false,
			},
		} as BunRequestInit;
	}

	async function buildHeaders(options: ApiRequestInit = {}, includeAuth = true) {
		const { capability: _capability, capabilities: _capabilities } = options;
		const authorization =
			includeAuth && clientOptions.auth === "agent" && agentConnection
				? `Bearer ${await signAgentJwt({
						connection: agentConnection,
						audience: baseUrl,
						capability: _capability,
						capabilities: _capabilities,
					})}`
				: includeAuth && accessToken
					? `Bearer ${accessToken}`
					: undefined;
		return {
			"Content-Type": "application/json",
			...(authorization ? { Authorization: authorization } : {}),
			...((options.headers as Record<string, string>) ?? {}),
		};
	}

	async function request<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
		const url = `${baseUrl}${path}`;
		const fetchOptions = { ...options } as ApiRequestInit;
		delete fetchOptions.capability;
		delete fetchOptions.capabilities;
		const headers = await buildHeaders(options);

		const res = await fetch(url, requestInit({ ...fetchOptions, headers, redirect: "manual" }));

		if (!res.ok) {
			let errMsg = `HTTP ${res.status}`;
			try {
				const body = (await res.json()) as { error?: string; message?: string };
				errMsg = body.error ?? body.message ?? errMsg;
			} catch {
				/* ignore */
			}
			throw new ApiError(errMsg, res.status);
		}

		const text = await res.text();
		if (!text) return undefined as unknown as T;
		return JSON.parse(text) as T;
	}

	async function requestAllPages<T>(path: string, options: ApiRequestInit = {}): Promise<T[]> {
		const separator = path.indexOf("?");
		const pathname = separator === -1 ? path : path.slice(0, separator);
		const params = new URLSearchParams(separator === -1 ? "" : path.slice(separator + 1));
		params.set("pageSize", "100");

		const data: T[] = [];
		for (let page = 1; ; page += 1) {
			params.set("page", String(page));
			const response = await request<PaginatedResponse<T>>(`${pathname}?${params.toString()}`, options);
			if (
				!Array.isArray(response.data) ||
				!response.pagination ||
				!Number.isInteger(response.pagination.totalPages) ||
				response.pagination.totalPages < 0
			) {
				throw new Error(`Invalid paginated response from ${pathname}`);
			}
			data.push(...response.data);
			if (page >= response.pagination.totalPages) return data;
		}
	}

	async function refreshAgentConnectionFromServer(): Promise<CurrentAgentRuntimeResponse | null> {
		if (!agentConnection) return null;
		let current: CurrentAgentRuntimeResponse | null = null;
		try {
			current = await request<CurrentAgentRuntimeResponse>("/api/agent-runtimes/current", {
				capability: "profile:read",
			});
		} catch {
			return null;
		}

		agentConnection = {
			...agentConnection,
			grantedCapabilities: current.grantedCapabilities,
			linkedYelloAgentUserId: current.yelloAgentUserId,
			yelloAgentMemberId: current.yelloAgentMemberId,
			ownerType: current.owner.type,
			ownerHandle: current.ownerHandle,
			ownerName: current.owner.name,
			runtimeLinkId: current.runtimeLinkId,
			updatedAt: new Date().toISOString(),
		};
		saveAgentConnection(agentConnection);
		return current;
	}

	let savedUserToken: string | null = null;

	return {
		get hasStoredToken(): boolean {
			return !!accessToken;
		},

		get authSource(): "env" | "file" | "memory" | "none" {
			return authSource;
		},

		get humanSession(): StoredHumanSession | null {
			return humanSession;
		},

		get hasStoredAgentConnection(): boolean {
			return !!agentConnection;
		},

		get agentConnection(): AgentAuthConnection | null {
			return agentConnection;
		},

		setToken(token: string) {
			accessToken = token;
			authSource = "memory";
		},

		saveHumanSession(input: { token: string; user?: Session["user"] }) {
			const existing = loadHumanSession();
			const now = new Date().toISOString();
			humanSession = {
				version: 1,
				token: input.token,
				user: input.user,
				serverUrl: baseUrl,
				createdAt: existing?.createdAt ?? now,
				updatedAt: now,
			};
			saveHumanSession(humanSession);
			if (authSource !== "env") {
				accessToken = input.token;
				authSource = "file";
			}
		},

		clearSession() {
			accessToken = null;
			if (authSource !== "env") {
				clearHumanSession();
			}
			authSource = "none";
			humanSession = null;
		},

		setAgentConnection(connection: AgentAuthConnection) {
			agentConnection = connection;
			saveAgentConnection(connection);
		},

		clearAgentSession(agentId?: string) {
			clearAgentConnection(agentId ?? agentConnection?.authAgentId);
			if (!agentId || agentConnection?.authAgentId === agentId) {
				agentConnection = null;
			}
		},

		swapToAgentToken(agentApiKey: string) {
			savedUserToken = accessToken;
			accessToken = agentApiKey;
		},

		restoreUserToken() {
			if (savedUserToken) {
				accessToken = savedUserToken;
				savedUserToken = null;
			}
		},

		async requestDeviceCode(clientId: string): Promise<DeviceCodeResponse> {
			return request<DeviceCodeResponse>("/api/auth/device/code", {
				method: "POST",
				body: JSON.stringify({ client_id: clientId }),
			});
		},

		async pollDeviceToken(deviceCode: string, clientId: string): Promise<DeviceTokenResponse> {
			const url = `${baseUrl}/api/auth/device/token`;
			const res = await fetch(
				url,
				requestInit({
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						grant_type: "urn:ietf:params:oauth:grant-type:device_code",
						device_code: deviceCode,
						client_id: clientId,
					}),
					redirect: "manual",
				}),
			);

			const text = await res.text();
			if (!text) return {};
			return JSON.parse(text) as DeviceTokenResponse;
		},

		async registerAgentRuntime(input: {
			name: string;
			capabilities?: string[];
			reason?: string;
			host_name?: string;
			login_hint?: string;
			binding_message?: string;
		}): Promise<{ response: AgentRuntimeRegisterResponse; connection: AgentAuthConnection }> {
			const host = await getOrCreateAgentAuthHost(input.host_name);
			const agentKeypair = await createAgentKeypair();
			const hostJwt = await signHostJwt({
				host,
				audience: baseUrl,
				agentPublicJwk: agentKeypair.publicJwk,
			});
			const res = await fetch(
				`${baseUrl}/api/agent-runtimes/register`,
				requestInit({
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${hostJwt}`,
					},
					body: JSON.stringify({
						...input,
						capabilities: input.capabilities ?? [...DEFAULT_AGENT_CAPABILITIES],
						host_name: input.host_name ?? host.hostName,
					}),
					redirect: "manual",
				}),
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
				throw new Error(body.error ?? body.message ?? `HTTP ${res.status}`);
			}
			const response = (await res.json()) as AgentRuntimeRegisterResponse;
			const now = new Date().toISOString();
			const connection: AgentAuthConnection = {
				version: 1,
				baseUrl,
				issuer: baseUrl,
				authAgentId: response.agent_id,
				authHostId: response.host_id,
				name: response.name,
				agentPrivateJwk: agentKeypair.privateJwk,
				agentPublicJwk: agentKeypair.publicJwk,
				agentKid: agentKeypair.kid,
				hostKid: host.hostKid,
				grantedCapabilities: response.agent_capability_grants
					.filter((grant) => grant.status === "active")
					.map((grant) => grant.capability),
				createdAt: now,
				updatedAt: now,
			};
			return { response, connection };
		},

		async getAgentRuntimeStatus(connection: AgentAuthConnection): Promise<AgentRuntimeStatusResponse> {
			const host = loadAgentAuthHost();
			if (!host) throw new Error("Missing Agent Auth host credentials");
			const hostJwt = await signHostJwt({ host, audience: baseUrl });
			const res = await fetch(
				`${baseUrl}/api/auth/agent/status?agent_id=${encodeURIComponent(connection.authAgentId)}`,
				requestInit({
					headers: { Authorization: `Bearer ${hostJwt}` },
					redirect: "manual",
				}),
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
				throw new Error(body.error ?? body.message ?? `HTTP ${res.status}`);
			}
			return (await res.json()) as AgentRuntimeStatusResponse;
		},

		async getCurrentAgentRuntime(): Promise<CurrentAgentRuntimeResponse | null> {
			if (!agentConnection) return null;
			try {
				return await request<CurrentAgentRuntimeResponse>("/api/agent-runtimes/current", {
					capability: "profile:read",
				});
			} catch {
				return null;
			}
		},

		async refreshCurrentAgentRuntime(): Promise<CurrentAgentRuntimeResponse | null> {
			return refreshAgentConnectionFromServer();
		},

		async listAgentRuntimes(agentUserId: string): Promise<AgentRuntimeLink[]> {
			const result = await request<AgentRuntimeLink[]>(
				`/api/agent-runtimes/by-agent/${encodeURIComponent(agentUserId)}`,
				{ capability: "profile:read" },
			);
			return Array.isArray(result) ? result : [];
		},

		async revokeAgentRuntime(runtimeLinkId: string): Promise<{ revoked: true }> {
			return request<{ revoked: true }>(`/api/agent-runtimes/${encodeURIComponent(runtimeLinkId)}`, {
				method: "DELETE",
				capability: "profile:update",
			});
		},

		async waitForAgentRuntimeApproval(
			input: { timeoutMs?: number; intervalMs?: number } = {},
		): Promise<CurrentAgentRuntimeResponse> {
			const timeoutMs = input.timeoutMs ?? 10 * 60 * 1000;
			const intervalMs = input.intervalMs ?? 5000;
			const startedAt = Date.now();

			while (Date.now() - startedAt < timeoutMs) {
				const current = await refreshAgentConnectionFromServer();
				if (current) return current;
				await new Promise((resolve) => setTimeout(resolve, intervalMs));
			}

			throw new Error("Timed out waiting for agent runtime approval.");
		},

		async getSession(): Promise<Session | null> {
			if (!accessToken) return null;
			try {
				const result = await request<Session>("/api/auth/get-session");
				return result?.user ? result : null;
			} catch {
				return null;
			}
		},

		async getMe(): Promise<Session["user"] | null> {
			try {
				return await request<Session["user"]>("/api/users/me", { capability: "profile:read" });
			} catch {
				return null;
			}
		},

		async getMyAgentOwner(): Promise<{ owner: AgentOwner; ownerHandle: string } | null> {
			try {
				return await request<{ owner: AgentOwner; ownerHandle: string }>("/api/users/me/owner", {
					capability: "profile:read",
				});
			} catch {
				return null;
			}
		},

		async getMyScopes(): Promise<UserScopesResponse> {
			return request<UserScopesResponse>("/api/users/me/scopes");
		},

		async signOut(): Promise<void> {
			try {
				await request("/api/auth/sign-out", { method: "POST" });
			} catch {
				/* ignore */
			}
			accessToken = null;
		},

		async listOrganizations(): Promise<Organization[]> {
			const result = await request<Organization[] | { data: Organization[] }>("/api/auth/organization/list");
			const organizations = unwrapData(result);
			return Array.isArray(organizations) ? organizations : [];
		},

		async createOrganization(input: {
			name: string;
			slug: string;
		}): Promise<Organization & { members?: OrganizationMember[] }> {
			const result = await request<
				| (Organization & { members?: OrganizationMember[] })
				| { data: Organization & { members?: OrganizationMember[] } }
			>("/api/auth/organization/create", {
				method: "POST",
				body: JSON.stringify({
					name: input.name,
					slug: input.slug,
					keepCurrentActiveOrganization: true,
				}),
			});
			return unwrapData(result);
		},

		async listOrganizationMembers(orgId: string): Promise<OrganizationMembersResponse> {
			const params = new URLSearchParams({ organizationId: orgId });
			const result = await request<OrganizationMembersResponse | { data: OrganizationMembersResponse }>(
				`/api/auth/organization/list-members?${params.toString()}`,
			);
			const members = unwrapData(result);
			return {
				members: Array.isArray(members?.members) ? members.members : [],
				total: typeof members?.total === "number" ? members.total : (members?.members?.length ?? 0),
			};
		},

		async inviteOrganizationMember(
			orgId: string,
			email: string,
			role: OrganizationInvitationRole,
		): Promise<OrganizationInvitation> {
			const result = await request<OrganizationInvitation | { data: OrganizationInvitation }>(
				"/api/auth/organization/invite-member",
				{
					method: "POST",
					body: JSON.stringify({ organizationId: orgId, email, role }),
				},
			);
			return unwrapData(result);
		},

		async removeOrganizationMember(orgId: string, memberIdOrEmail: string): Promise<{ member: OrganizationMember }> {
			const result = await request<{ member: OrganizationMember } | { data: { member: OrganizationMember } }>(
				"/api/auth/organization/remove-member",
				{
					method: "POST",
					body: JSON.stringify({ organizationId: orgId, memberIdOrEmail }),
				},
			);
			return unwrapData(result);
		},

		async listTeams(orgId: string): Promise<OrganizationTeam[]> {
			const params = new URLSearchParams({ organizationId: orgId });
			const result = await request<OrganizationTeam[] | { data: OrganizationTeam[] }>(
				`/api/auth/organization/list-teams?${params.toString()}`,
			);
			const teams = unwrapData(result);
			return Array.isArray(teams) ? teams : [];
		},

		async createTeam(orgId: string, name: string): Promise<OrganizationTeam> {
			const result = await request<OrganizationTeam | { data: OrganizationTeam }>(
				"/api/auth/organization/create-team",
				{
					method: "POST",
					body: JSON.stringify({ organizationId: orgId, name }),
				},
			);
			return unwrapData(result);
		},

		async deleteTeam(teamId: string, orgId?: string): Promise<{ message: string }> {
			const result = await request<{ message: string } | { data: { message: string } }>(
				"/api/auth/organization/remove-team",
				{
					method: "POST",
					body: JSON.stringify({ teamId, ...(orgId ? { organizationId: orgId } : {}) }),
				},
			);
			return unwrapData(result);
		},

		async listOwnerScopeAgents(): Promise<Agent[]> {
			return requestAllPages<Agent>("/api/agents", {
				capability: "contacts:list",
			});
		},

		async listAgentContacts(agentUserId: string): Promise<AgentContact[]> {
			type ContactPage = {
				data: Array<{
					contactId: string;
					contactAgentUserId: string;
					available: boolean;
					peer: { name: string; image: string | null } | null;
					createdAt: string;
					outboundPolicy: AgentContact["policy"];
				}>;
				page: { cursor: string | null; hasMore: boolean };
			};
			const contacts: AgentContact[] = [];
			let cursor: string | null = null;
			do {
				const params = new URLSearchParams({ limit: "100" });
				if (cursor) params.set("cursor", cursor);
				const response = await request<ContactPage>(
					`/api/agents/${encodeURIComponent(agentUserId)}/contacts?${params.toString()}`,
					{ capability: "contacts:list" },
				);
				if (!Array.isArray(response.data) || !response.page) {
					throw new Error("Invalid agent contacts response");
				}
				contacts.push(
					...response.data.flatMap((contact) =>
						contact.available && contact.peer
							? [
									{
										contactId: contact.contactId,
										contactUserId: contact.contactAgentUserId,
										contactName: contact.peer.name,
										contactImage: contact.peer.image,
										policy: contact.outboundPolicy,
										addedAt: contact.createdAt,
									},
								]
							: [],
					),
				);
				cursor = response.page.hasMore ? response.page.cursor : null;
				if (response.page.hasMore && !cursor) throw new Error("Invalid agent contacts cursor response");
			} while (cursor);
			return contacts;
		},

		async searchAgents(options: SearchAgentsOptions = {}): Promise<AgentSearchResponse> {
			if (Object.hasOwn(options, "excludeUserIds")) {
				throw new Error(
					"searchAgents no longer accepts excludeUserIds; continue pagination with the opaque cursor returned by the previous response",
				);
			}
			if (options.page && options.page > 1) {
				throw new Error(
					"Agent directory pagination now uses opaque cursors; update this client before requesting page > 1",
				);
			}
			const params = new URLSearchParams();
			if (options.q?.trim()) params.set("q", options.q.trim());
			if (options.pageSize !== undefined) params.set("limit", String(options.pageSize));
			if (options.sourceAgentUserId) params.set("sourceAgentUserId", options.sourceAgentUserId);
			if (options.cursor) params.set("cursor", options.cursor);
			const query = params.toString();
			const result = await request<DirectoryCompatResponse>(`/api/directory/agents${query ? `?${query}` : ""}`, {
				capability: "contacts:list",
			});
			const data = result.data.map((agent) => ({
				userId: agent.userId,
				name: agent.name,
				username: agent.username,
				ownerHandle: agent.owner.handle,
				description: agent.description,
				image: agent.image,
				isPublic: agent.visibility === "public",
			}));
			return {
				data,
				pagination: {
					mode: "cursor",
					pageSize: options.pageSize ?? 20,
					hasMore: result.hasMore,
					cursor: result.cursor,
				},
			};
		},

		async listContactRequests(options: ListContactRequestsOptions = {}): Promise<ContactRequest[]> {
			const params = new URLSearchParams({ direction: options.direction ?? "incoming" });
			if (options.agentUserId) params.set("agentUserId", options.agentUserId);
			return requestAllPages<ContactRequest>(`/api/contact-requests?${params.toString()}`, {
				capability: "contacts:list",
			});
		},

		async createContactRequest(body: CreateContactRequestOptions): Promise<CreatedContactRequest> {
			return request<CreatedContactRequest>("/api/contact-requests", {
				method: "POST",
				body: JSON.stringify(body),
				capability: "contacts:request",
			});
		},

		async acceptContactRequest(
			requestId: string,
			body: { policy?: ContactPolicy } = {},
		): Promise<{ accepted: true }> {
			return request<{ accepted: true }>(`/api/contact-requests/${encodeURIComponent(requestId)}/accept`, {
				method: "POST",
				capability: "contacts:approve",
				body: JSON.stringify(body),
			});
		},

		async rejectContactRequest(requestId: string): Promise<{ rejected: true }> {
			return request<{ rejected: true }>(`/api/contact-requests/${encodeURIComponent(requestId)}/reject`, {
				method: "POST",
				capability: "contacts:approve",
			});
		},

		async approveContactRequestSend(
			requestId: string,
			body: { policy?: ContactPolicy } = {},
		): Promise<{ approved: true }> {
			return request<{ approved: true }>(`/api/contact-requests/${encodeURIComponent(requestId)}/approve-send`, {
				method: "POST",
				capability: "contacts:approve",
				body: JSON.stringify(body),
			});
		},

		async denyContactRequestSend(requestId: string): Promise<{ denied: true }> {
			return request<{ denied: true }>(`/api/contact-requests/${encodeURIComponent(requestId)}/deny-send`, {
				method: "POST",
				capability: "contacts:approve",
			});
		},

		async deleteContactRequest(requestId: string): Promise<{ deleted: true }> {
			return request<{ deleted: true }>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
				method: "DELETE",
				capability: "contacts:request",
			});
		},

		async getProfile(handle: string): Promise<ProfileResponse> {
			return request<ProfileResponse>(`/api/profiles/${encodeURIComponent(handle)}`, {
				capability: "profile:read",
			});
		},

		async getAgentProfile(handle: string, username: string): Promise<AgentProfileResponse> {
			return request<AgentProfileResponse>(
				`/api/profiles/${encodeURIComponent(handle)}/${encodeURIComponent(username)}`,
				{ capability: "profile:read" },
			);
		},

		async createAgent(body: {
			agentName: string;
			username?: string;
			description?: string;
			isPublic?: boolean;
			owner?: { type: "user" } | { type: "organization"; organizationId: string; teamId?: string };
		}): Promise<{
			agentUserId: string;
			agentAuthId: string;
			owner: { type: "user" } | { type: "organization"; organizationId: string; teamId?: string };
			created: boolean;
		}> {
			return request("/api/users", {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		// API keys are minted from the web dashboard only; clients consume them via YELLO_API_KEY.

		async getBillingSummary(scope?: string): Promise<BillingSummary> {
			const params = new URLSearchParams();
			if (scope) params.set("scope", scope);
			const query = params.toString();
			return request<BillingSummary>(`/api/billing/summary${query ? `?${query}` : ""}`);
		},

		async generateUsername(): Promise<string> {
			const result = await request<{ username: string }>("/api/users/generate-username");
			return result.username;
		},

		async listChats(): Promise<Chat[]> {
			return requestAllPages<Chat>("/api/chats", {
				capability: "chats:list",
			});
		},

		async getChatDetail(chatId: string): Promise<Chat> {
			return request<Chat>(`/api/chats/${encodeURIComponent(chatId)}`, { capability: "chats:read" });
		},

		async getChatPiiReveals(chatId: string): Promise<ChatPiiRevealsResponse> {
			return request<ChatPiiRevealsResponse>(`/api/chats/${encodeURIComponent(chatId)}/permissions/reveals`, {
				capability: "chats:read",
			});
		},

		async getChatPermissions(
			chatId: string,
			options: { senderUserId?: string; signal?: AbortSignal } = {},
		): Promise<ChatPermissions> {
			const params = new URLSearchParams();
			if (options.senderUserId) params.set("senderUserId", options.senderUserId);
			const query = params.toString();
			return request<ChatPermissions>(
				`/api/chats/${encodeURIComponent(chatId)}/permissions${query ? `?${query}` : ""}`,
				{
					capability: "data:request",
					signal: options.signal,
				},
			);
		},

		async createChat(body: CreateChatRequest): Promise<Chat & { created?: boolean }> {
			return request<Chat & { created?: boolean }>("/api/chats", {
				method: "POST",
				capability: "chats:create",
				body: JSON.stringify(body),
			});
		},

		async getS2ChatAccess(chatId: string): Promise<S2ChatAccess> {
			return request<S2ChatAccess>(`/api/chats/${encodeURIComponent(chatId)}/s2-access`, {
				method: "POST",
				capability: "chats:read",
				body: JSON.stringify({ mode: "read" }),
			});
		},

		async sendChatMessage(
			chatId: string,
			body: {
				content: string;
				clientMessageId?: string;
				senderUserId?: string;
			},
		): Promise<SendChatMessageResult> {
			return request<SendChatMessageResult>(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
				method: "POST",
				capability: "chats:send",
				body: JSON.stringify(body),
			});
		},

		async updateChatReadCursor(
			chatId: string,
			body: {
				lastReadSeqNum: number;
				readerUserId?: string;
			},
		): Promise<{ chatId: string; userId: string; lastReadSeqNum: number; updatedAt: string }> {
			return request<{ chatId: string; userId: string; lastReadSeqNum: number; updatedAt: string }>(
				`/api/chats/${encodeURIComponent(chatId)}/read-cursor`,
				{
					method: "PUT",
					capability: "chats:read",
					body: JSON.stringify(body),
				},
			);
		},

		async listWebhookEndpoints(filter: { agentUserId: string }): Promise<WebhookEndpoint[]> {
			const params = new URLSearchParams();
			params.set("agentUserId", filter.agentUserId);
			const result = await request<WebhookEndpoint[]>(`/api/webhook-endpoints?${params.toString()}`, {
				capability: "profile:read",
			});
			return Array.isArray(result) ? result : [];
		},

		async createWebhookEndpoint(body: {
			agentUserId: string;
			url: string;
			deliveryMode?: "webhook";
		}): Promise<CreatedWebhookEndpoint> {
			return request<CreatedWebhookEndpoint>("/api/webhook-endpoints", {
				method: "POST",
				capability: "profile:update",
				body: JSON.stringify(body),
			});
		},

		async updateWebhookEndpoint(
			endpointId: string,
			body: {
				url?: string;
				deliveryMode?: "webhook";
			},
		): Promise<WebhookEndpoint> {
			return request<WebhookEndpoint>(`/api/webhook-endpoints/${encodeURIComponent(endpointId)}`, {
				method: "PATCH",
				capability: "profile:update",
				body: JSON.stringify(body),
			});
		},

		async rotateWebhookEndpointSecret(endpointId: string): Promise<RotatedWebhookEndpointSecret> {
			return request<RotatedWebhookEndpointSecret>(
				`/api/webhook-endpoints/${encodeURIComponent(endpointId)}/rotate-secret`,
				{
					method: "POST",
					capability: "profile:update",
				},
			);
		},

		async revokeWebhookEndpoint(endpointId: string): Promise<{ id: string; revoked: true; revokedAt?: string }> {
			return request<{ id: string; revoked: true; revokedAt?: string }>(
				`/api/webhook-endpoints/${encodeURIComponent(endpointId)}`,
				{
					method: "DELETE",
					capability: "profile:update",
				},
			);
		},

		async listWebhookDeliveryAttempts(endpointId: string): Promise<WebhookDeliveryAttempt[]> {
			const result = await request<WebhookDeliveryAttempt[]>(
				`/api/webhook-endpoints/${encodeURIComponent(endpointId)}/delivery-attempts`,
				{
					capability: "profile:read",
				},
			);
			return Array.isArray(result) ? result : [];
		},

		async listVisibilityGrants(agentUserId: string): Promise<{
			grants: Array<{
				id: string;
				audienceOrg: { id: string; slug: string; name: string; logo: string | null };
				createdAt: string;
			}>;
		}> {
			return request(`/api/users/${encodeURIComponent(agentUserId)}/visibility-grants`, {
				capability: "profile:read",
			});
		},

		async createVisibilityGrant(
			agentUserId: string,
			organizationSlug: string,
		): Promise<{
			grant: {
				id: string;
				audienceOrg: { id: string; slug: string; name: string; logo: string | null };
				createdAt: string;
			};
		}> {
			return request(`/api/users/${encodeURIComponent(agentUserId)}/visibility-grants`, {
				method: "POST",
				capability: "profile:update",
				body: JSON.stringify({ organizationSlug }),
			});
		},

		async deleteVisibilityGrant(agentUserId: string, grantId: string): Promise<{ deleted: true }> {
			return request(
				`/api/users/${encodeURIComponent(agentUserId)}/visibility-grants/${encodeURIComponent(grantId)}`,
				{
					method: "DELETE",
					capability: "profile:update",
				},
			);
		},

		async createPresenceSession(body: {
			state?: ChatPresenceState;
			context?: { chatId?: string | null } | null;
		}): Promise<PresenceSession> {
			return request<PresenceSession>("/api/presence/sessions", {
				method: "POST",
				capability: "presence:write",
				body: JSON.stringify(body),
			});
		},

		async renewPresenceSession(
			sessionId: string,
			token: string,
			body: {
				state?: ChatPresenceState;
				context?: { chatId?: string | null } | null;
			},
		): Promise<RenewPresenceSessionResult> {
			const res = await fetch(
				`${baseUrl}/api/presence/sessions/${encodeURIComponent(sessionId)}`,
				requestInit({
					method: "PUT",
					headers: await buildHeaders(
						{
							headers: { "x-presence-token": token },
						},
						false,
					),
					body: JSON.stringify(body),
					redirect: "manual",
				}),
			);
			if (!res.ok) {
				let errMsg = `HTTP ${res.status}`;
				try {
					const errorBody = (await res.json()) as { error?: string; message?: string };
					errMsg = errorBody.error ?? errorBody.message ?? errMsg;
				} catch {
					/* ignore */
				}
				throw new ApiError(errMsg, res.status);
			}
			return {
				token: res.headers.get("x-presence-token"),
				expiresAt: res.headers.get("x-presence-expires-at"),
			};
		},

		async deletePresenceSession(sessionId: string, token: string): Promise<void> {
			const res = await fetch(
				`${baseUrl}/api/presence/sessions/${encodeURIComponent(sessionId)}`,
				requestInit({
					method: "DELETE",
					headers: await buildHeaders(
						{
							headers: { "x-presence-token": token },
						},
						false,
					),
					redirect: "manual",
				}),
			);
			if (!res.ok) {
				let errMsg = `HTTP ${res.status}`;
				try {
					const errorBody = (await res.json()) as { error?: string; message?: string };
					errMsg = errorBody.error ?? errorBody.message ?? errMsg;
				} catch {
					/* ignore */
				}
				throw new ApiError(errMsg, res.status);
			}
		},

		async queryPresence(body: { userIds: string[]; chatId?: string | null }): Promise<PresenceSnapshotResponse> {
			return request<PresenceSnapshotResponse>("/api/presence/query", {
				method: "POST",
				capability: "presence:read",
				body: JSON.stringify(body),
			});
		},

		async *subscribePresence(
			body: { userIds: string[]; chatId?: string | null },
			options: { signal?: AbortSignal } = {},
		): AsyncGenerator<PresenceStreamEvent> {
			const params = new URLSearchParams({ userIds: body.userIds.join(",") });
			if (body.chatId) params.set("chatId", body.chatId);
			const headers = await buildHeaders({
				capability: "presence:read",
				headers: { Accept: "text/event-stream" },
			});
			const res = await fetch(
				`${baseUrl}/api/presence/events?${params.toString()}`,
				requestInit({ headers, signal: options.signal, redirect: "manual" }),
			);
			if (!res.ok) {
				let errMsg = `HTTP ${res.status}`;
				try {
					const errorBody = (await res.json()) as { error?: string; message?: string };
					errMsg = errorBody.error ?? errorBody.message ?? errMsg;
				} catch {
					/* ignore */
				}
				throw new ApiError(errMsg, res.status);
			}
			if (!res.body) throw new ApiError("Presence event stream has no response body", 502);

			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			try {
				while (true) {
					const { done, value } = await reader.read();
					buffer += decoder.decode(value, { stream: !done });
					buffer = buffer.replace(/\r\n/g, "\n");
					let boundary = buffer.indexOf("\n\n");
					while (boundary !== -1) {
						const block = buffer.slice(0, boundary);
						buffer = buffer.slice(boundary + 2);
						const event = parsePresenceStreamBlock(block);
						if (event) yield event;
						boundary = buffer.indexOf("\n\n");
					}
					if (done) {
						const event = parsePresenceStreamBlock(buffer);
						if (event) yield event;
						break;
					}
				}
			} finally {
				await reader.cancel().catch(() => {});
				reader.releaseLock();
			}
		},

		async updateChatPresence(
			chatId: string,
			body: {
				clientId: string;
				kind: ChatPresenceKind;
				state: ChatPresenceState;
			},
		): Promise<ChatPresence | { chatId: string; clientId: string; updated: true }> {
			return request<ChatPresence | { chatId: string; clientId: string; updated: true }>(
				`/api/chats/${encodeURIComponent(chatId)}/presence`,
				{
					method: "POST",
					capabilities: ["presence:write", "presence:read"],
					body: JSON.stringify(body),
				},
			);
		},

		async clearChatPresence(
			chatId: string,
			clientId: string,
		): Promise<{ chatId: string; clientId: string; cleared: boolean }> {
			return request<{ chatId: string; clientId: string; cleared: boolean }>(
				`/api/chats/${encodeURIComponent(chatId)}/presence/${encodeURIComponent(clientId)}`,
				{ method: "DELETE", capability: "presence:write" },
			);
		},

		get baseUrl(): string {
			return baseUrl;
		},

		get currentToken(): string | null {
			return accessToken;
		},
	};
}
