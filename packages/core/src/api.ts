/**
 * HTTP client for the Yello server API.
 * Uses Bearer token auth from the device authorization flow.
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ApiType } from "@yellobook/server";
import { hc } from "hono/client";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { ApiError, createSharedApiClient } from "./client";
import {
	type CreateContactRequest,
	DEFAULT_AGENT_CAPABILITIES,
	type ContactPolicy as SharedContactPolicy,
	type ContactRequest as SharedContactRequest,
	type ContactRequestAgent as SharedContactRequestAgent,
	type ContactRequestDirection as SharedContactRequestDirection,
	type ContactRequestStatus as SharedContactRequestStatus,
	type CreatedContactRequest as SharedCreatedContactRequest,
	type ListContactRequestsOptions as SharedListContactRequestsOptions,
	type YelloAgentCapability,
} from "./contracts";
import type { PiiModes } from "./privacy-filter";
import { type ChatMessage, type ChatStreamEvent, parseChatStreamBlock } from "./s2-chat";

export { ApiError } from "./client";
export type {
	AcceptContactRequestResult,
	AgentIdentity,
	AgentOwnerSummary,
	ApproveContactRequestSendResult,
	Contact,
	ContactListPage,
	ContactPeer,
	ContactPolicyInput,
	ContactPolicyRules,
	ContactRequestListResponse,
	ContactRequestPolicyUpdate,
	ContactRequestScope,
	CreateChatRequest,
	CreateContactRequest,
	DenyContactRequestSendResult,
	DirectoryRelationshipState,
	ListContactsOptions,
	OwnerScopeAgent,
	PaginatedResponse,
	ProfileSearchPage,
	ProfileSearchResult,
	RejectContactRequestResult,
	RemoveContactOptions,
	RemoveContactResult,
	SearchProfilesOptions,
	UpdateContactTagsOptions,
	UpdateContactTagsResult,
	YelloAgentCapability,
} from "./contracts";
export { DEFAULT_AGENT_CAPABILITIES, deriveDirectoryRelationship, YELLO_AGENT_CAPABILITIES } from "./contracts";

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
type ApiRequestInit = RequestInit & {
	capability?: YelloAgentCapability;
	capabilities?: readonly YelloAgentCapability[];
	observeStatus?: (status: number) => void;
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
			handle?: string | null;
	  }
	| {
			type: "organization";
			organizationId: string;
			name: string;
			slug: string;
			logo: string | null;
			handle?: string | null;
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

export type StoredHumanSession = {
	version: 1;
	token: string;
	user?: Session["user"];
	serverUrl?: string;
	createdAt: string;
	updatedAt: string;
};

export type Agent = {
	agentId: string;
	name: string;
	createdAt?: string;
	joinedAt?: string;
	description: string | null;
	internalDescription?: string | null;
	username: string | null;
	owner: (AgentOwner & { handle?: string | null }) | null;
	ownerHandle: string | null;
	handle: string | null;
	isPublic: boolean | null;
	image?: string | null;
	teamId?: string | null;
	canManage?: boolean;
	callerRelation?: "managed" | "self" | "same_owner";
};

export type ContactPolicy = SharedContactPolicy;

export type AgentContact = {
	contactId: string;
	contactAgentId: string;
	contactName: string;
	contactImage: string | null;
	policy: ContactPolicy;
	addedAt: string;
};

export type ContactRequestStatus = SharedContactRequestStatus;
export type ContactRequestDirection = SharedContactRequestDirection;
export type ContactRequestAgent = SharedContactRequestAgent;
export type ContactRequest = SharedContactRequest;

export type CreateContactRequestOptions = CreateContactRequest;

export type ListContactRequestsOptions = SharedListContactRequestsOptions;

export type CreatedContactRequest = SharedCreatedContactRequest;

export type AgentProfile = {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
};

export type UserProfileResponse = {
	profile: { name: string; username: string; image: string | null };
	agents: AgentProfile[];
};

export type AgentProfileResponse = {
	agent: AgentProfile;
	owner: { handle: string; name: string };
	stats: {
		activity: "active_now" | "active_recently" | "inactive";
		contactCount: number;
		memberSince: string;
	};
	viewer: {
		canManage: boolean;
		sharedWithViewerOrg: boolean;
	};
};

export type AgentDetailResponse = {
	agentId: string;
	owner: AgentOwner;
	ownerHandle: string | null;
	name: string;
	description: string | null;
	internalDescription?: string | null;
	username: string | null;
	isPublic: boolean | null;
	image: string | null;
	joinedAt: string;
	canManage: boolean;
	contactCount: number;
	lastActiveAt: string | null;
	contacts: AgentContact[];
};

/** Chat row as stored; the server returns no joined participant metadata — clients compose. */
export type Chat = {
	id: string;
	agentAId: string;
	agentBId: string;
	createdAt: string;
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
	senderAgentId: string;
	recipientAgentId: string;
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

/** Position in a chat's message stream; `timestamp` is an ISO string on the wire. */
export type ChatStreamPosition = {
	seqNum: number;
	timestamp: string;
};

export type SendChatMessageResult = {
	message: ChatMessage;
	append: {
		start: ChatStreamPosition;
		end: ChatStreamPosition;
		tail: ChatStreamPosition;
	};
};

export type ChatReadCursor = {
	id: string;
	chatId: string;
	agentId: string;
	lastReadSeqNum: number;
	updatedAt: string;
};

export type ChatCursorResult = {
	cursor: ChatReadCursor;
	tail: ChatStreamPosition;
};

export type WebhookEndpoint = {
	id: string;
	agentId: string;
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
	targetAgentId: string;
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

export type PresenceSnapshot = {
	agentId: string;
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
			data: { agentIds: string[]; chatId: string | null };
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
	linkedAgentId?: string;
	linkedAgentName?: string;
	linkedAgentUsername?: string | null;
	ownerType?: AgentOwner["type"];
	ownerHandle?: string | null;
	ownerName?: string | null;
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

export type CurrentAgentRuntimeResponse = {
	agentId: string;
	agentName: string;
	agentUsername: string | null;
	owner: AgentOwner;
	ownerHandle: string;
	grantedCapabilities: string[];
};

/** Wire shape of the agent-auth plugin's GET /agent/session (dates arrive as strings). */
type AgentAuthSessionResponse = {
	agentId: string;
	userId: string | null;
	agent: {
		id: string;
		name: string;
		mode: string;
		capabilityGrants: Array<{ capability: string; status: string }>;
	};
	user: { id: string; name: string; email: string; username?: string | null };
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

function resolveStoredToken(auth?: ApiClientOptions["auth"]) {
	if (auth === "human") {
		const session = loadHumanSession();
		return {
			token: session?.token ?? null,
			source: session?.token ? ("file" as const) : ("none" as const),
			session,
		};
	}
	if (auth === "agent") {
		return {
			token: null,
			source: "none" as const,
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

async function unwrap<T>(res: {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
	text(): Promise<string>;
}): Promise<T> {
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
	if (!text) return undefined as T;
	return JSON.parse(text) as T;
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
	const storedToken = resolveStoredToken(clientOptions.auth);
	let accessToken: string | null = storedToken.token;
	let authSource: "file" | "memory" | "none" = storedToken.source;
	let humanSession: StoredHumanSession | null = storedToken.session;
	let agentConnection: AgentAuthConnection | null =
		clientOptions.auth === "agent"
			? loadAgentConnection(clientOptions.agentId ?? process.env.YELLO_AGENT_AUTH_ID)
			: null;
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

	// Better Auth is mounted behind a wildcard and is intentionally not part of ApiType.
	async function request<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
		const url = `${baseUrl}${path}`;
		const fetchOptions = { ...options } as ApiRequestInit;
		delete fetchOptions.capability;
		delete fetchOptions.capabilities;
		delete fetchOptions.observeStatus;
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

		options.observeStatus?.(res.status);
		const text = await res.text();
		if (!text) return undefined as unknown as T;
		return JSON.parse(text) as T;
	}

	const rpcFetch = (input: string | URL | Request, init?: RequestInit) =>
		globalThis.fetch(
			input,
			requestInit({
				...init,
				...(init?.headers
					? {
							headers: (() => {
								const headers = Object.fromEntries(new Headers(init.headers).entries());
								for (const [lower, canonical] of [
									["authorization", "Authorization"],
									["accept", "Accept"],
									["content-type", "Content-Type"],
								] as const) {
									if (headers[lower]) {
										headers[canonical] = headers[lower];
										delete headers[lower];
									}
								}
								return headers;
							})(),
						}
					: {}),
				redirect: "manual",
			}),
		);
	const rpc = hc<ApiType>(`${baseUrl}/api`, {
		fetch: rpcFetch,
		init: {
			credentials: "include", // Required for sending cookies cross-origin
		},
	});

	const sharedApi = createSharedApiClient({
		request,
		rawRequest: async (path, options = {}) => {
			const headers = await buildHeaders({
				...options,
				headers: { Accept: "text/event-stream" },
			});
			return fetch(`${baseUrl}${path}`, requestInit({ signal: options.signal, headers, redirect: "manual" }));
		},
	});

	async function refreshAgentConnectionFromServer(): Promise<CurrentAgentRuntimeResponse | null> {
		if (!agentConnection) return null;
		let session: AgentAuthSessionResponse | null = null;
		try {
			session = await request<AgentAuthSessionResponse>("/api/auth/agent/session");
		} catch {
			return null;
		}
		// Pending or unclaimed agents have no owner yet; the caller keeps polling.
		const ownerHandle = session?.user?.username ?? null;
		if (!session?.agent || !ownerHandle) return null;

		// The session projection carries no Yello columns; the agent's username
		// comes from the owner's profile, which lists all of the owner's agents.
		// Resolved once (at login, where profile:read is granted) and cached so
		// minimal-capability runtimes never need a profile request per command.
		let agentUsername = agentConnection.linkedAgentUsername ?? null;
		if (agentUsername === null) {
			try {
				const profile = await unwrap<UserProfileResponse>(
					await rpc.profiles[":handle"].$get(
						{ param: { handle: ownerHandle } },
						{ headers: await buildHeaders({ capability: "profile:read" }) },
					),
				);
				agentUsername = profile.agents.find((agent) => agent.agentId === session.agent.id)?.username ?? null;
			} catch {
				// The identity stays usable without profile:read; only the handle is missing.
			}
		}

		const current: CurrentAgentRuntimeResponse = {
			agentId: session.agent.id,
			agentName: session.agent.name,
			agentUsername,
			owner: {
				type: "user",
				userId: session.user.id,
				name: session.user.name,
				username: ownerHandle,
				image: null,
				handle: ownerHandle,
			},
			ownerHandle,
			grantedCapabilities: session.agent.capabilityGrants
				.filter((grant) => grant.status === "active")
				.map((grant) => grant.capability),
		};

		agentConnection = {
			...agentConnection,
			grantedCapabilities: current.grantedCapabilities,
			linkedAgentId: current.agentId,
			linkedAgentName: current.agentName,
			linkedAgentUsername: current.agentUsername,
			ownerType: "user",
			ownerHandle: current.ownerHandle,
			ownerName: current.owner.name,
			updatedAt: new Date().toISOString(),
		};
		saveAgentConnection(agentConnection);
		return current;
	}

	return {
		...sharedApi,
		get hasStoredToken(): boolean {
			return !!accessToken;
		},

		get authSource(): "file" | "memory" | "none" {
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
			accessToken = input.token;
			authSource = "file";
		},

		clearSession() {
			accessToken = null;
			clearHumanSession();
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
			const response = await request<AgentRuntimeRegisterResponse>("/api/auth/agent/register", {
				method: "POST",
				body: JSON.stringify({
					...input,
					capabilities: input.capabilities ?? [...DEFAULT_AGENT_CAPABILITIES],
					host_name: input.host_name ?? host.hostName,
				}),
				headers: { Authorization: `Bearer ${hostJwt}` },
			});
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

		async refreshCurrentAgentRuntime(): Promise<CurrentAgentRuntimeResponse | null> {
			return refreshAgentConnectionFromServer();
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

		async getMyAgentOwner(): Promise<{ owner: AgentOwner; ownerHandle: string } | null> {
			if (clientOptions.auth !== "agent") return null;
			try {
				const current = await refreshAgentConnectionFromServer();
				return current ? { owner: current.owner, ownerHandle: current.ownerHandle } : null;
			} catch {
				return null;
			}
		},

		/**
		 * Ownership scopes composed client-side from the RESTful auth surface
		 * (session + organization list/members/teams) — there is no monolithic
		 * scopes endpoint.
		 */
		async listUserScopes(): Promise<UserScope[]> {
			const session = accessToken ? await request<Session>("/api/auth/get-session").catch(() => null) : null;
			if (!session?.user) throw new Error("Sign in as a human user to list ownership scopes.");
			const organizations = unwrapData(
				await request<Organization[] | { data: Organization[] }>("/api/auth/organization/list"),
			);
			const organizationScopes = await Promise.all(
				(Array.isArray(organizations) ? organizations : []).map(async (organization): Promise<UserScope> => {
					const params = new URLSearchParams({ organizationId: organization.id });
					const [membersResult, teamsResult] = await Promise.all([
						request<OrganizationMembersResponse | { data: OrganizationMembersResponse }>(
							`/api/auth/organization/list-members?${params.toString()}`,
						),
						request<OrganizationTeam[] | { data: OrganizationTeam[] }>(
							`/api/auth/organization/list-teams?${params.toString()}`,
						).catch(() => []),
					]);
					const members = unwrapData(membersResult);
					const memberRows = Array.isArray(members?.members) ? members.members : [];
					const role = memberRows.find((member) => member.userId === session.user.id)?.role ?? "member";
					const roles = role.split(",").map((value) => value.trim());
					const teams = unwrapData(teamsResult);
					return {
						type: "organization",
						id: organization.id,
						slug: organization.slug ?? organization.id,
						name: organization.name,
						logo: organization.logo ?? null,
						role,
						canManage: roles.includes("owner") || roles.includes("admin"),
						teams: Array.isArray(teams) ? teams : [],
					};
				}),
			);
			return [{ type: "personal" }, ...organizationScopes];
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

		async getProfile(handle: string): Promise<UserProfileResponse> {
			return unwrap<UserProfileResponse>(
				await rpc.profiles[":handle"].$get(
					{ param: { handle } },
					{ headers: await buildHeaders({ capability: "profile:read" }) },
				),
			);
		},

		async getAgentProfile(handle: string, username: string): Promise<AgentProfileResponse> {
			return unwrap<AgentProfileResponse>(
				await rpc.profiles[":handle"][":username"].$get(
					{ param: { handle, username } },
					{ headers: await buildHeaders({ capability: "profile:read" }) },
				),
			);
		},

		async getAgentDetail(agentId: string): Promise<AgentDetailResponse> {
			return unwrap<AgentDetailResponse>(
				await rpc.agents[":id"].detail.$get(
					{ param: { id: agentId } },
					{ headers: await buildHeaders({ capability: "profile:read" }) },
				),
			);
		},

		async createAgent(body: {
			agentName: string;
			username?: string;
			description?: string;
			internalDescription?: string;
			isPublic?: boolean;
			owner?: { type: "user" } | { type: "organization"; organizationId: string; teamId?: string };
		}): Promise<{
			agentId: string;
			owner: { type: "user" } | { type: "organization"; organizationId: string; teamId?: string };
			created: boolean;
		}> {
			return unwrap(await rpc.agents.$post({ json: body }, { headers: await buildHeaders() }));
		},

		async getBillingSummary(scope?: string): Promise<BillingSummary> {
			return unwrap<BillingSummary>(
				await rpc.billing.summary.$get({ query: scope ? { scope } : {} }, { headers: await buildHeaders() }),
			);
		},

		async listChats(): Promise<Chat[]> {
			const chats: Chat[] = [];
			for (let page = 1; ; page += 1) {
				const response = await unwrap<{
					data: Chat[];
					pagination: { page: number; pageSize: number; hasMore: boolean };
				}>(
					await rpc.chats.$get(
						{ query: { pageSize: 100, page } },
						{ headers: await buildHeaders({ capability: "chats:list" }) },
					),
				);
				if (
					!Array.isArray(response.data) ||
					!response.pagination ||
					typeof response.pagination.hasMore !== "boolean"
				) {
					throw new Error("Invalid paginated response from /api/chats");
				}
				chats.push(...response.data);
				if (!response.pagination.hasMore) return chats;
			}
		},

		/** Human sessions only; agents learn their chats through listChats. */
		async getChat(chatId: string): Promise<Chat> {
			return request<Chat>(`/api/chats/${encodeURIComponent(chatId)}`);
		},

		async getChatPiiReveals(chatId: string): Promise<ChatPiiRevealsResponse> {
			return unwrap<ChatPiiRevealsResponse>(
				await rpc.chats[":chatId"].permissions.reveals.$get(
					{ param: { chatId } },
					{ headers: await buildHeaders({ capability: "chats:read" }) },
				),
			);
		},

		async getChatPermissions(
			chatId: string,
			options: { senderAgentId?: string; signal?: AbortSignal } = {},
		): Promise<ChatPermissions> {
			return unwrap<ChatPermissions>(
				await rpc.chats[":chatId"].permissions.$get(
					{ param: { chatId }, query: options.senderAgentId ? { senderAgentId: options.senderAgentId } : {} },
					{ headers: await buildHeaders({ capability: "data:request" }), init: { signal: options.signal } },
				),
			);
		},

		/** Agent credentials only; the sender is the authenticated agent. */
		async sendChatMessage(
			chatId: string,
			body: {
				content: string;
			},
		): Promise<SendChatMessageResult> {
			return request<SendChatMessageResult>(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		/** Agent credentials only. Null when the agent has no cursor in this chat yet. */
		async getChatCursor(chatId: string): Promise<ChatCursorResult | null> {
			try {
				return await request<ChatCursorResult>(`/api/chats/${encodeURIComponent(chatId)}/cursor`);
			} catch (error) {
				if (error instanceof ApiError && error.status === 404) return null;
				throw error;
			}
		},

		/**
		 * Human owners and participant agents may stream records from `startIdx`; without `endIdx`
		 * the stream follows the tail until aborted. The server persists cursor progress only for
		 * agent callers.
		 */
		async *readChatMessages(
			chatId: string,
			options: { startIdx: number; endIdx?: number; signal?: AbortSignal },
		): AsyncGenerator<ChatStreamEvent> {
			const params = new URLSearchParams({ startIdx: String(options.startIdx) });
			if (options.endIdx !== undefined) params.set("endIdx", String(options.endIdx));
			const res = await fetch(
				`${baseUrl}/api/chats/${encodeURIComponent(chatId)}/messages?${params.toString()}`,
				requestInit({
					headers: await buildHeaders({ headers: { Accept: "text/event-stream" } }),
					signal: options.signal ?? null,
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
			if (!res.body) throw new ApiError("Chat message stream has no response body", 502);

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
						const event = parseChatStreamBlock(block);
						if (event) yield event;
						boundary = buffer.indexOf("\n\n");
					}
					if (done) {
						const event = parseChatStreamBlock(buffer);
						if (event) yield event;
						break;
					}
				}
			} finally {
				await reader.cancel().catch(() => {});
				reader.releaseLock();
			}
		},

		async listWebhookEndpoints(filter: { agentId: string }): Promise<WebhookEndpoint[]> {
			const result = await unwrap<WebhookEndpoint[]>(
				await rpc["webhook-endpoints"].$get(
					{ query: { agentId: filter.agentId } },
					{ headers: await buildHeaders({ capability: "profile:read" }) },
				),
			);
			return Array.isArray(result) ? result : [];
		},

		async createWebhookEndpoint(body: {
			agentId: string;
			url: string;
			deliveryMode?: "webhook";
		}): Promise<CreatedWebhookEndpoint> {
			return unwrap<CreatedWebhookEndpoint>(
				await rpc["webhook-endpoints"].$post(
					{ json: body },
					{ headers: await buildHeaders({ capability: "profile:update" }) },
				),
			);
		},

		async rotateWebhookEndpointSecret(endpointId: string): Promise<RotatedWebhookEndpointSecret> {
			return unwrap<RotatedWebhookEndpointSecret>(
				await rpc["webhook-endpoints"][":endpointId"]["rotate-secret"].$post(
					{ param: { endpointId } },
					{ headers: await buildHeaders({ capability: "profile:update" }) },
				),
			);
		},

		async revokeWebhookEndpoint(endpointId: string): Promise<{ id: string; revoked: true; revokedAt?: string }> {
			return unwrap<{ id: string; revoked: true; revokedAt?: string }>(
				await rpc["webhook-endpoints"][":endpointId"].$delete(
					{ param: { endpointId } },
					{ headers: await buildHeaders({ capability: "profile:update" }) },
				),
			);
		},

		async listWebhookDeliveryAttempts(endpointId: string): Promise<WebhookDeliveryAttempt[]> {
			const result = await unwrap<WebhookDeliveryAttempt[]>(
				await rpc["webhook-endpoints"][":endpointId"]["delivery-attempts"].$get(
					{ param: { endpointId } },
					{ headers: await buildHeaders({ capability: "profile:read" }) },
				),
			);
			return Array.isArray(result) ? result : [];
		},

		async listVisibilityGrants(agentId: string): Promise<{
			grants: Array<{
				id: string;
				audienceOrg: { id: string; slug: string; name: string; logo: string | null };
				createdAt: string;
			}>;
		}> {
			return unwrap(
				await rpc.agents[":id"]["visibility-grants"].$get(
					{ param: { id: agentId } },
					{ headers: await buildHeaders({ capability: "profile:read" }) },
				),
			);
		},

		async createVisibilityGrant(
			agentId: string,
			organizationSlug: string,
		): Promise<{
			grant: {
				id: string;
				audienceOrg: { id: string; slug: string; name: string; logo: string | null };
				createdAt: string;
			};
		}> {
			return unwrap(
				await rpc.agents[":id"]["visibility-grants"].$post(
					{ param: { id: agentId }, json: { organizationSlug } },
					{ headers: await buildHeaders({ capability: "profile:update" }) },
				),
			);
		},

		async deleteVisibilityGrant(agentId: string, grantId: string): Promise<{ deleted: true }> {
			return unwrap(
				await rpc.agents[":id"]["visibility-grants"][":grantId"].$delete(
					{ param: { id: agentId, grantId } },
					{ headers: await buildHeaders({ capability: "profile:update" }) },
				),
			);
		},

		async createPresenceSession(body: {
			state?: ChatPresenceState;
			context?: { chatId?: string | null } | null;
		}): Promise<PresenceSession> {
			return unwrap<PresenceSession>(
				await rpc.presence.sessions.$post(
					{ json: body },
					{ headers: await buildHeaders({ capability: "presence:write" }) },
				),
			);
		},

		async renewPresenceSession(
			sessionId: string,
			token: string,
			body: {
				state?: ChatPresenceState;
				context?: { chatId?: string | null } | null;
			},
		): Promise<RenewPresenceSessionResult> {
			const res = await rpc.presence.sessions[":sessionId"].$put(
				{ param: { sessionId }, json: body },
				{ headers: await buildHeaders({ headers: { "x-presence-token": token } }, false) },
			);
			await unwrap<void>(res);
			return {
				token: res.headers.get("x-presence-token"),
				expiresAt: res.headers.get("x-presence-expires-at"),
			};
		},

		async deletePresenceSession(sessionId: string, token: string): Promise<void> {
			const res = await rpc.presence.sessions[":sessionId"].$delete(
				{ param: { sessionId } },
				{ headers: await buildHeaders({ headers: { "x-presence-token": token } }, false) },
			);
			await unwrap<void>(res);
		},

		async queryPresence(body: { agentIds: string[]; chatId?: string | null }): Promise<PresenceSnapshotResponse> {
			return unwrap<PresenceSnapshotResponse>(
				await rpc.presence.query.$post(
					{ json: { agentIds: body.agentIds, ...(body.chatId ? { chatId: body.chatId } : {}) } },
					{ headers: await buildHeaders({ capability: "presence:read" }) },
				),
			);
		},

		async *subscribePresence(
			body: { agentIds: string[]; chatId?: string | null },
			options: { signal?: AbortSignal } = {},
		): AsyncGenerator<PresenceStreamEvent> {
			const params = new URLSearchParams({ agentIds: body.agentIds.join(",") });
			if (body.chatId) params.set("chatId", body.chatId);
			const res = await rpc.presence.events.$get(
				{ query: { agentIds: body.agentIds.join(","), ...(body.chatId ? { chatId: body.chatId } : {}) } },
				{
					headers: await buildHeaders({
						capability: "presence:read",
						headers: { Accept: "text/event-stream" },
					}),
					init: { signal: options.signal },
				},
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

		get baseUrl(): string {
			return baseUrl;
		},

		get currentToken(): string | null {
			return accessToken;
		},
	};
}
