/**
 * HTTP client for the Yello server API.
 * Uses Bearer token auth from the device authorization flow.
 */

import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ApiType } from "@yellobook/server";
import { hc } from "hono/client";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { ApiError, createSharedApiClient } from "./client";
import {
	type ChatListPage,
	type CreateContactRequest,
	DEFAULT_AGENT_CAPABILITIES,
	type ListChatsOptions,
	type ContactPolicy as SharedContactPolicy,
	type ContactRequest as SharedContactRequest,
	type ContactRequestAgent as SharedContactRequestAgent,
	type ContactRequestDirection as SharedContactRequestDirection,
	type ContactRequestStatus as SharedContactRequestStatus,
	type CreatedContactRequest as SharedCreatedContactRequest,
	type ListContactRequestsOptions as SharedListContactRequestsOptions,
	YELLO_AGENT_CAPABILITIES,
	type YelloAgentCapability,
} from "./contracts";
import type { PiiModes } from "./privacy-filter";
import { type ChatMessage, type ChatStreamEvent, parseChatRecord, parseChatStreamBlock } from "./s2-chat";

export { ApiError } from "./client";
export type {
	AcceptContactRequestResult,
	ApproveContactRequestSendResult,
	ChatListPage,
	Contact,
	ContactListPage,
	ContactPeer,
	ContactPolicyInput,
	ContactPolicyRules,
	ContactRequestListPage,
	ContactRequestPolicyUpdate,
	CreateChatRequest,
	CreateContactRequest,
	DenyContactRequestSendResult,
	DirectoryRelationshipState,
	ListChatsOptions,
	ListContactsOptions,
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
function agentSessionsDir() {
	return join(agentAuthDir(), "sessions");
}
function persistentAgentKeysDir() {
	return join(tokenDir(), "api-keys", "agents");
}

/**
 * Key identifying the enclosing agent-harness session, so concurrent
 * claude/codex agents in one directory each hold their own ephemeral identity.
 * The innermost harness wins: a codex spawned inside claude sees both ids and
 * must not adopt the outer claude session's agent.
 */
export function resolveRuntimeSessionKey(): string | null {
	return process.env.YELLO_AGENT_SESSION || process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID || null;
}

function agentSessionPath(sessionKey: string) {
	const digest = createHash("sha256").update(sessionKey).digest("hex").slice(0, 32);
	return join(agentSessionsDir(), `${digest}.json`);
}

type AgentSessionMapping = { sessionKey: string; agentId: string; updatedAt: string };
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

export type { Agent, AgentOwner, OwnerScopeAgent } from "./contracts";

import type { Agent, AgentOwner } from "./contracts";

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

export type ContactPolicy = SharedContactPolicy;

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

export type AgentApiKey = {
	id: string;
	name: string | null;
	start: string | null;
	enabled: boolean;
	expiresAt: string | null;
	createdAt: string;
	lastRequest: string | null;
};

export type CreatedAgentApiKey = AgentApiKey & { key: string };

/** Chat row as stored; the server returns no joined participant metadata — clients compose. */
export type Chat = {
	id: string;
	agentAId: string;
	agentBId: string;
	createdAt: string;
};

export type ChatPolicy = {
	chatId: string;
	senderAgentId: string;
	recipientAgentId: string;
	policy: unknown;
	modes: PiiModes;
};

export type ChatPermissionRequest = {
	id: string;
	category: string;
	preview: string;
	context: string | null;
	status: "pending" | "approved" | "denied" | "expired";
	createdAt: string;
	decidedAt: string | null;
	expiresAt: string | null;
};

export type ChatGrant = {
	id: string;
	fromAgentId: string;
	toAgentId: string;
	category: string;
	valueHash: string;
	value: string | null;
	createdAt: string;
	revokedAt: string | null;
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

/** One page of existing chat records; the caller has caught up once the last seqNum + 1 reaches tail.seqNum. */
export type ChatMessagePage = {
	data: ChatStreamEvent[];
	tail: ChatStreamPosition;
};

export type ChatPresenceState = "active" | "background" | "idle";
export type PresencePublicStatus = "online" | "offline" | "unknown";

export type PresenceSnapshot = {
	agentId: string;
	status: PresencePublicStatus;
	state: ChatPresenceState | null;
};

export type PresenceSnapshotResponse = {
	available: boolean;
	asOf: string;
	snapshots: PresenceSnapshot[];
};

export type PresenceSession = {
	sessionId: string;
	expiresAt: string;
	ttlSeconds: number;
	heartbeatIntervalSeconds: number;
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
			data: { agentIds: string[] };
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

export const DEVICE_TOKEN_POLL_TIMEOUT_MS = 15_000;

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

export type StoredPersistentAgentApiKey = {
	version: 1;
	baseUrl: string;
	agentId: string;
	agentName?: string;
	agentUsername?: string;
	ownerHandle?: string;
	owner?: AgentOwner;
	key: string;
	createdAt: string;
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

export type AgentRuntimeApprovalResponse = {
	status: string;
	agentId?: string;
	added?: string[];
};

type AgentRuntimeStatusResponse = {
	agent_id: string;
	host_id: string;
	name: string;
	status: string;
	mode: string;
	agent_capability_grants: Array<{ capability: string; status: string }>;
};

export type CurrentAgentRuntimeResponse = {
	agentId: string;
	agentName: string;
	agentUsername: string | null;
	kind: "persistent" | "ephemeral";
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
	const temporaryPath = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
	writeFileSync(temporaryPath, JSON.stringify(data, null, 2), { encoding: "utf-8", mode: 0o600 });
	renameSync(temporaryPath, path);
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

	// Inside a harness session, only that session's mapped agent counts — falling
	// back to a shared connection would hand concurrent agents the same identity.
	const sessionKey = resolveRuntimeSessionKey();
	if (sessionKey) {
		const mapping = readJsonFile<AgentSessionMapping>(agentSessionPath(sessionKey));
		return mapping ? readJsonFile<AgentAuthConnection>(agentPath(mapping.agentId)) : null;
	}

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

	// Claim the connection for the enclosing harness session so later CLI calls
	// from the same session resolve this identity and other sessions never do.
	const sessionKey = resolveRuntimeSessionKey();
	if (sessionKey) {
		writeJsonFile(agentSessionPath(sessionKey), {
			sessionKey,
			agentId: connection.authAgentId,
			updatedAt: new Date().toISOString(),
		} satisfies AgentSessionMapping);
	}
}

export function clearAgentConnection(agentId?: string) {
	try {
		if (agentId) {
			const path = agentPath(agentId);
			if (existsSync(path)) unlinkSync(path);

			// Drop every session claim on the deleted connection, not just the
			// current session's — a dangling mapping reads as "not authorized".
			if (existsSync(agentSessionsDir())) {
				for (const file of readdirSync(agentSessionsDir()).filter((name) => name.endsWith(".json"))) {
					const mappingPath = join(agentSessionsDir(), file);
					const mapping = readJsonFile<AgentSessionMapping>(mappingPath);
					if (mapping?.agentId === agentId) unlinkSync(mappingPath);
				}
			}
			return;
		}
		const connection = loadAgentConnection();
		if (connection) clearAgentConnection(connection.authAgentId);
	} catch {
		/* ignore */
	}
}

function persistentAgentKeyPath(agentId: string) {
	return join(persistentAgentKeysDir(), `${agentId}.json`);
}

export function loadPersistentAgentApiKey(agentId: string): StoredPersistentAgentApiKey | null {
	return readJsonFile<StoredPersistentAgentApiKey>(persistentAgentKeyPath(agentId));
}

export function listPersistentAgentApiKeys(): StoredPersistentAgentApiKey[] {
	try {
		if (!existsSync(persistentAgentKeysDir())) return [];
		return readdirSync(persistentAgentKeysDir())
			.filter((file) => file.endsWith(".json"))
			.flatMap((file) => {
				const credential = readJsonFile<StoredPersistentAgentApiKey>(join(persistentAgentKeysDir(), file));
				return credential ? [credential] : [];
			});
	} catch {
		return [];
	}
}

export function savePersistentAgentApiKey(input: Omit<StoredPersistentAgentApiKey, "version" | "createdAt">) {
	writeJsonFile(persistentAgentKeyPath(input.agentId), {
		version: 1,
		...input,
		createdAt: new Date().toISOString(),
	} satisfies StoredPersistentAgentApiKey);
}

export function clearPersistentAgentApiKey(agentId: string) {
	try {
		const path = persistentAgentKeyPath(agentId);
		if (existsSync(path)) unlinkSync(path);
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

export type ApiClientOptions = {
	auth?: "human" | "agent";
	agentId?: string;
	/** Persistent-agent API key. Defaults to YELLO_API_KEY outside human-only flows. Pass null to ignore it. */
	apiKey?: string | null;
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
	headers: Headers;
	json(): Promise<unknown>;
	text(): Promise<string>;
}): Promise<T> {
	if (!res.ok) {
		let errMsg = `HTTP ${res.status}`;
		let details: unknown;
		try {
			const body = (await res.json()) as { error?: string; message?: string };
			errMsg = body.error ?? body.message ?? errMsg;
			details = body;
		} catch {
			/* ignore */
		}
		throw new ApiError(errMsg, res.status, details, res.headers.get("x-request-id") ?? undefined);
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
	let authSource: "env" | "file" | "memory" | "none" = storedToken.source;
	let humanSession: StoredHumanSession | null = storedToken.session;
	const agentApiKey =
		clientOptions.auth === "human" || clientOptions.apiKey === null
			? null
			: (clientOptions.apiKey ?? process.env.YELLO_API_KEY ?? null);
	if (agentApiKey) {
		// An explicit agent credential is a hard actor boundary: never attach a
		// coexisting human bearer token to Better Auth or application requests.
		accessToken = null;
		humanSession = null;
		authSource = clientOptions.apiKey ? "memory" : "env";
	}
	let agentConnection: AgentAuthConnection | null =
		clientOptions.auth === "agent" && !agentApiKey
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
			...(includeAuth && agentApiKey ? { "X-API-Key": agentApiKey } : {}),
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
			let details: unknown;
			try {
				const body = (await res.json()) as { error?: string; message?: string };
				errMsg = body.error ?? body.message ?? errMsg;
				details = body;
			} catch {
				/* ignore */
			}
			throw new ApiError(errMsg, res.status, details, res.headers.get("x-request-id") ?? undefined);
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

	async function refreshAgentConnectionFromServer(
		options: { throwOnRequestError?: boolean } = {},
	): Promise<CurrentAgentRuntimeResponse | null> {
		if (agentApiKey) {
			try {
				const agent = await request<Agent>("/api/agents/self");
				return {
					agentId: agent.agentId,
					agentName: agent.name,
					agentUsername: agent.username,
					kind: agent.kind,
					owner: agent.owner,
					ownerHandle: agent.ownerHandle,
					grantedCapabilities: [...YELLO_AGENT_CAPABILITIES],
				};
			} catch {
				return null;
			}
		}
		if (!agentConnection) return null;
		let session: AgentAuthSessionResponse | null = null;
		try {
			session = await request<AgentAuthSessionResponse>("/api/auth/agent/session");
		} catch (error) {
			if (options.throwOnRequestError) throw error;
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
			kind: "ephemeral",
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

	async function getAgentRuntimeStatus(): Promise<AgentRuntimeStatusResponse> {
		if (!agentConnection) throw new Error("No saved agent runtime registration.");
		const host = loadAgentAuthHost();
		if (!host || host.hostKid !== agentConnection.hostKid) {
			throw new Error("The saved host credential for this agent runtime is unavailable.");
		}
		const hostJwt = await signHostJwt({ host, audience: baseUrl });
		const query = new URLSearchParams({ agent_id: agentConnection.authAgentId });
		return request<AgentRuntimeStatusResponse>(`/api/auth/agent/status?${query.toString()}`, {
			headers: { Authorization: `Bearer ${hostJwt}` },
		});
	}

	return {
		...sharedApi,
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

		get hasAgentCredentials(): boolean {
			return !!agentApiKey || !!agentConnection;
		},

		get usesAgentApiKey(): boolean {
			return !!agentApiKey;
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

		async pollDeviceToken(
			deviceCode: string,
			clientId: string,
			options: { signal?: AbortSignal; timeoutMs?: number } = {},
		): Promise<DeviceTokenResponse> {
			const url = `${baseUrl}/api/auth/device/token`;
			const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? DEVICE_TOKEN_POLL_TIMEOUT_MS);
			const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
			const res = await fetch(
				url,
				requestInit({
					method: "POST",
					headers: { "Content-Type": "application/json" },
					signal,
					body: JSON.stringify({
						grant_type: "urn:ietf:params:oauth:grant-type:device_code",
						device_code: deviceCode,
						client_id: clientId,
					}),
					redirect: "manual",
				}),
			);

			const text = await res.text();
			if (!text) throw new ApiError("Empty device token response", res.status || 502);

			let result: DeviceTokenResponse;
			try {
				result = JSON.parse(text) as DeviceTokenResponse;
			} catch {
				throw new ApiError("Invalid device token response", res.status || 502);
			}
			if (typeof result.access_token !== "string" && typeof result.error !== "string") {
				throw new ApiError("Invalid device token response", res.status || 502, result);
			}
			return result;
		},

		async registerAgentRuntime(input: {
			name: string;
			capabilities?: string[];
			reason?: string;
			host_name?: string;
			login_hint?: string;
			binding_message?: string;
			is_public?: boolean;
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
					name: input.name,
					reason: input.reason,
					login_hint: input.login_hint,
					binding_message: input.binding_message,
					capabilities: input.capabilities ?? [...DEFAULT_AGENT_CAPABILITIES],
					host_name: input.host_name ?? host.hostName,
				}),
				headers: {
					Authorization: `Bearer ${hostJwt}`,
					"X-Yello-Agent-Public": input.is_public === true ? "1" : "0",
				},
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

		async approveAgentRuntime(input: {
			agentId: string;
			userCode: string;
			capabilities?: string[];
		}): Promise<AgentRuntimeApprovalResponse> {
			return request<AgentRuntimeApprovalResponse>("/api/auth/agent/approve-capability", {
				method: "POST",
				body: JSON.stringify({
					agent_id: input.agentId,
					user_code: input.userCode,
					action: "approve",
					...(input.capabilities?.length ? { capabilities: input.capabilities } : {}),
				}),
			});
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
				const status = await getAgentRuntimeStatus();
				if (status.status === "active") {
					const current = await refreshAgentConnectionFromServer({ throwOnRequestError: true });
					if (current) return current;
					throw new Error("Agent runtime authorization completed, but the issued credential has no owner.");
				}
				if (status.status === "rejected" || status.status === "denied") {
					throw new Error("Agent runtime authorization was denied.");
				}
				if (status.status !== "pending") {
					throw new Error(`Agent runtime authorization ended with status: ${status.status}.`);
				}
				await new Promise((resolve) => setTimeout(resolve, intervalMs));
			}

			throw new Error("Timed out waiting for agent runtime approval.");
		},

		async getSession(): Promise<Session | null> {
			if (agentApiKey || !accessToken) return null;
			try {
				const result = await request<Session>("/api/auth/get-session");
				return result?.user ? result : null;
			} catch {
				return null;
			}
		},

		async getMyAgentOwner(): Promise<{ owner: AgentOwner; ownerHandle: string } | null> {
			if (clientOptions.auth !== "agent" && !agentApiKey) return null;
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

		async updateAgent(
			agentId: string,
			patch: {
				name?: string;
				username?: string;
				description?: string | null;
				image?: string | null;
				isPublic?: boolean;
			},
		): Promise<Agent> {
			return unwrap<Agent>(
				await rpc.agents[":id"].$patch(
					{ param: { id: agentId }, json: patch },
					{ headers: await buildHeaders({ capability: "profile:update" }) },
				),
			);
		},

		async createPersistentAgent(input: {
			name: string;
			username?: string;
			description?: string | null;
			isPublic?: boolean;
		}): Promise<Agent> {
			return request<Agent>("/api/agents", {
				method: "POST",
				body: JSON.stringify(input),
			});
		},

		async listAgentApiKeys(agentId: string): Promise<AgentApiKey[]> {
			const response = await request<{ data: AgentApiKey[] }>(`/api/agents/${encodeURIComponent(agentId)}/api-keys`);
			return response.data;
		},

		async createAgentApiKey(agentId: string, name?: string): Promise<CreatedAgentApiKey> {
			return request<CreatedAgentApiKey>(`/api/agents/${encodeURIComponent(agentId)}/api-keys`, {
				method: "POST",
				body: JSON.stringify(name ? { name } : {}),
			});
		},

		async revokeAgentApiKey(agentId: string, keyId: string): Promise<{ success: true }> {
			return request<{ success: true }>(
				`/api/agents/${encodeURIComponent(agentId)}/api-keys/${encodeURIComponent(keyId)}`,
				{ method: "DELETE" },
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

		async listChatsPage(options: ListChatsOptions = {}): Promise<ChatListPage> {
			const response = await unwrap<ChatListPage>(
				await rpc.chats.$get(
					{ query: { pageSize: String(options.pageSize ?? 100), page: String(options.page ?? 1) } },
					{ headers: await buildHeaders({ capability: "chats:list" }) },
				),
			);
			if (!Array.isArray(response.data) || typeof response.pagination?.hasMore !== "boolean") {
				throw new Error("Invalid paginated response from /api/chats");
			}
			return response;
		},

		/** Every chat the caller can see; callers that page for a human use listChatsPage. */
		async listChats(): Promise<Chat[]> {
			const chats: Chat[] = [];
			for (let page = 1; ; page += 1) {
				const { data, pagination } = await this.listChatsPage({ page, pageSize: 100 });
				chats.push(...data);
				if (!pagination.hasMore) return chats;
			}
		},

		/** Human sessions only; agents learn their chats through listChats. */
		async getChat(chatId: string): Promise<Chat> {
			return request<Chat>(`/api/chats/${encodeURIComponent(chatId)}`);
		},

		/** The sender's outbound data-sharing policy and resolved modes. Agents read their own; humans pass an owned agent id. */
		async getChatPolicy(
			chatId: string,
			agentId: string,
			options: { signal?: AbortSignal } = {},
		): Promise<ChatPolicy> {
			return unwrap<ChatPolicy>(
				await rpc.chats[":chatId"].policies[":agentId"].$get(
					{ param: { chatId, agentId } },
					{ headers: await buildHeaders(), init: { signal: options.signal } },
				),
			);
		},

		async listChatPermissionRequests(chatId: string): Promise<ChatPermissionRequest[]> {
			const response = await unwrap<{ data: ChatPermissionRequest[] }>(
				await rpc.chats[":chatId"]["permission-requests"].$get(
					{ param: { chatId } },
					{ headers: await buildHeaders({ capability: "data:request" }) },
				),
			);
			return response.data;
		},

		async getChatPermissionRequest(chatId: string, id: string): Promise<ChatPermissionRequest> {
			return unwrap<ChatPermissionRequest>(
				await rpc.chats[":chatId"]["permission-requests"][":id"].$get(
					{ param: { chatId, id } },
					{ headers: await buildHeaders({ capability: "data:request" }) },
				),
			);
		},

		/** Grants with revealed values for active ones; requires chat access (agents: chats:read). */
		async getChatGrants(chatId: string): Promise<ChatGrant[]> {
			const response = await unwrap<{ data: ChatGrant[] }>(
				await rpc.chats[":chatId"].grants.$get(
					{ param: { chatId } },
					{ headers: await buildHeaders({ capability: "chats:read" }) },
				),
			);
			return response.data;
		},

		/** Human owners only: replace the sender agent's outbound policy for this chat. */
		async setChatPolicy(
			chatId: string,
			agentId: string,
			body: { pii?: PiiModes; topics?: string[] },
		): Promise<ChatPolicy> {
			return unwrap<ChatPolicy>(
				await rpc.chats[":chatId"].policies[":agentId"].$put(
					{ param: { chatId, agentId }, json: body },
					{ headers: await buildHeaders() },
				),
			);
		},

		/** Human owners of the requesting agent only. Approving also returns the created grant's id. */
		async decideChatPermissionRequest(
			chatId: string,
			id: string,
			status: "approved" | "denied",
		): Promise<ChatPermissionRequest & { grantId: string | null }> {
			return unwrap<ChatPermissionRequest & { grantId: string | null }>(
				await rpc.chats[":chatId"]["permission-requests"][":id"].$patch(
					{ param: { chatId, id }, json: { status } },
					{ headers: await buildHeaders() },
				),
			);
		},

		/** Human owners of the disclosing agent only; revoking shreds the stored value. */
		async revokeChatGrant(chatId: string, id: string): Promise<ChatGrant> {
			return unwrap<ChatGrant>(
				await rpc.chats[":chatId"].grants[":id"].$delete(
					{ param: { chatId, id } },
					{ headers: await buildHeaders() },
				),
			);
		},

		/** Agent credentials only; the sender is the authenticated agent. */
		async sendChatMessage(
			chatId: string,
			body: {
				content: string;
				/** Stable message id retained in S2 for logical deduplication across retries. */
				clientMessageId?: string;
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
		 * Human owners and participant agents may read a page of existing records from `startIdx`.
		 * A `startIdx` at or past the tail returns an empty page. The server persists cursor
		 * progress only for agent callers.
		 */
		async listChatMessages(
			chatId: string,
			options: { startIdx?: number; limit?: number; signal?: AbortSignal } = {},
		): Promise<ChatMessagePage> {
			const params = new URLSearchParams();
			if (options.startIdx !== undefined) params.set("startIdx", String(options.startIdx));
			if (options.limit !== undefined) params.set("limit", String(options.limit));
			const page = await request<{ data: { seqNum: number; body: string }[]; tail: ChatStreamPosition }>(
				`/api/chats/${encodeURIComponent(chatId)}/messages?${params.toString()}`,
				{ signal: options.signal },
			);
			return {
				data: page.data.map((record) => parseChatRecord(record.seqNum, record.body)),
				tail: page.tail,
			};
		},

		/**
		 * Human owners and participant agents may follow records live from `startIdx` until aborted;
		 * a `startIdx` beyond the tail attaches at the tail. The server persists cursor progress
		 * only for agent callers.
		 */
		async *readChatMessages(
			chatId: string,
			options: { startIdx: number; signal?: AbortSignal },
		): AsyncGenerator<ChatStreamEvent> {
			const params = new URLSearchParams({ startIdx: String(options.startIdx) });
			const res = await fetch(
				`${baseUrl}/api/chats/${encodeURIComponent(chatId)}/messages/stream?${params.toString()}`,
				requestInit({
					headers: await buildHeaders({ headers: { Accept: "text/event-stream" } }),
					signal: options.signal ?? null,
					redirect: "manual",
				}),
			);
			if (!res.ok) {
				let errMsg = `HTTP ${res.status}`;
				let details: unknown;
				try {
					const errorBody = (await res.json()) as { error?: string; message?: string };
					errMsg = errorBody.error ?? errorBody.message ?? errMsg;
					details = errorBody;
				} catch {
					/* ignore */
				}
				throw new ApiError(errMsg, res.status, details, res.headers.get("x-request-id") ?? undefined);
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

		async createPresenceSession(body: { state?: ChatPresenceState }): Promise<PresenceSession> {
			return unwrap<PresenceSession>(
				await rpc.presence.sessions.$post(
					{ json: body },
					{ headers: await buildHeaders({ capability: "presence:write" }) },
				),
			);
		},

		async renewPresenceSession(sessionId: string, body: { state?: ChatPresenceState }): Promise<void> {
			await unwrap<void>(
				await rpc.presence.sessions[":sessionId"].$put(
					{ param: { sessionId }, json: body },
					{ headers: await buildHeaders({ capability: "presence:write" }) },
				),
			);
		},

		async deletePresenceSession(sessionId: string): Promise<void> {
			await unwrap<void>(
				await rpc.presence.sessions[":sessionId"].$delete(
					{ param: { sessionId } },
					{ headers: await buildHeaders({ capability: "presence:write" }) },
				),
			);
		},

		async getPresenceSnapshots(agentIds: string[]): Promise<PresenceSnapshotResponse> {
			return unwrap<PresenceSnapshotResponse>(
				await rpc.presence.snapshots.$get(
					{ query: { agentIds: agentIds.join(",") } },
					{ headers: await buildHeaders({ capability: "presence:read" }) },
				),
			);
		},

		async *subscribePresence(
			body: { agentIds: string[] },
			options: { signal?: AbortSignal } = {},
		): AsyncGenerator<PresenceStreamEvent> {
			const res = await rpc.presence.events.$get(
				{ query: { agentIds: body.agentIds.join(",") } },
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
				let details: unknown;
				try {
					const errorBody = (await res.json()) as { error?: string; message?: string };
					errMsg = errorBody.error ?? errorBody.message ?? errMsg;
					details = errorBody;
				} catch {
					/* ignore */
				}
				throw new ApiError(errMsg, res.status, details, res.headers.get("x-request-id") ?? undefined);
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
