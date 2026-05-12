/**
 * HTTP client for the Yello server API.
 * Uses Bearer token auth from the device authorization flow.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const TOKEN_DIR = join(homedir(), ".config", "yello");
const TOKEN_FILE = join(TOKEN_DIR, "session.json");

export type Session = {
	user: {
		id: string;
		name: string;
		email: string;
		role: string;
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
};

export type Agent = {
	memberId: string;
	userId: string;
	name: string;
	role: string;
	joinedAt: string;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	isPublic: boolean | null;
	image?: string | null;
};

export type OrganizationProfile = {
	organization: Organization & {
		logo: string | null;
		createdAt: string;
	};
	agents: Agent[];
};

export type OrganizationAgentProfile = {
	organization: OrganizationProfile["organization"];
	agent: Agent;
};

export type Chat = {
	id: string;
	organizationId: string;
	userAId: string;
	userBId: string;
	createdAt: string;
	userAName: string;
	userAImage: string | null;
	userAUsername: string | null;
	userBName: string;
	userBImage: string | null;
	userBUsername: string | null;
};

export type ChatPresenceState = "active" | "background" | "idle";
export type ChatPresenceKind = "web" | "agent";

export type ChatPresenceParticipant = {
	userId: string;
	status: "online" | "offline";
	state: ChatPresenceState | null;
	kind: ChatPresenceKind | null;
	connectionCount: number;
	lastSeenAt: string | null;
};

export type ChatPresence = {
	chatId: string;
	expiresInSeconds: number;
	participants: ChatPresenceParticipant[];
};

export type S2ChatAccess = {
	basin: string;
	endpoint: string;
	stream: string;
	accessToken: string;
	expiresAt: string;
	mode: "read" | "read-write";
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

export type ChatMessageSignature = {
	v: 1;
	chatId: string;
	organizationId: string;
	authorUserId: string;
	createdAt: string;
	kid: string;
	alg: "ES256";
	signature: string;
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

function loadToken(): string | null {
	try {
		if (!existsSync(TOKEN_FILE)) return null;
		const data = JSON.parse(readFileSync(TOKEN_FILE, "utf-8"));
		return data.access_token ?? null;
	} catch {
		return null;
	}
}

function saveToken(accessToken: string) {
	mkdirSync(TOKEN_DIR, { recursive: true });
	writeFileSync(TOKEN_FILE, JSON.stringify({ access_token: accessToken }), "utf-8");
}

function clearToken() {
	try {
		if (existsSync(TOKEN_FILE)) unlinkSync(TOKEN_FILE);
	} catch {
		/* ignore */
	}
}

export function createApiClient(baseUrl: string) {
	let accessToken: string | null = loadToken();

	async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
		const url = `${baseUrl}${path}`;
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
			...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
			...((options.headers as Record<string, string>) ?? {}),
		};

		const res = await fetch(url, { ...options, headers, redirect: "manual" });

		if (!res.ok) {
			let errMsg = `HTTP ${res.status}`;
			try {
				const body = (await res.json()) as { error?: string; message?: string };
				errMsg = body.error ?? body.message ?? errMsg;
			} catch {
				/* ignore */
			}
			throw new Error(errMsg);
		}

		const text = await res.text();
		if (!text) return undefined as unknown as T;
		return JSON.parse(text) as T;
	}

	let savedUserToken: string | null = null;

	return {
		get hasStoredToken(): boolean {
			return !!accessToken;
		},

		setToken(token: string) {
			accessToken = token;
			saveToken(token);
		},

		clearSession() {
			accessToken = null;
			clearToken();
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
			const res = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					grant_type: "urn:ietf:params:oauth:grant-type:device_code",
					device_code: deviceCode,
					client_id: clientId,
				}),
				redirect: "manual",
			});

			const text = await res.text();
			if (!text) return {};
			return JSON.parse(text) as DeviceTokenResponse;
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

		async signOut(): Promise<void> {
			try {
				await request("/api/auth/sign-out", { method: "POST" });
			} catch {
				/* ignore */
			}
			accessToken = null;
			clearToken();
		},

		async listOrganizations(): Promise<Organization[]> {
			const result = await request<Organization[] | { data: Organization[] }>("/api/auth/organization/list");
			if (Array.isArray(result)) return result;
			if (result && typeof result === "object" && "data" in result) {
				return (result as { data: Organization[] }).data ?? [];
			}
			return [];
		},

		async listAgents(organizationId: string): Promise<Agent[]> {
			const result = await request<Agent[]>(`/api/users?organizationId=${encodeURIComponent(organizationId)}`);
			return Array.isArray(result) ? result : [];
		},

		async getOrganizationProfile(slug: string): Promise<OrganizationProfile> {
			return request<OrganizationProfile>(`/api/organizations/${encodeURIComponent(slug)}`);
		},

		async getOrganizationAgentProfile(slug: string, username: string): Promise<OrganizationAgentProfile> {
			return request<OrganizationAgentProfile>(
				`/api/organizations/${encodeURIComponent(slug)}/${encodeURIComponent(username)}`,
			);
		},

		async createAgent(body: {
			organizationId: string;
			agentName: string;
			username?: string;
			description?: string;
			isPublic?: boolean;
		}): Promise<{ agentUserId: string; agentAuthId: string; organizationId: string; created: boolean }> {
			return request("/api/users", {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		async createApiKeyForAgent(memberId: string): Promise<string> {
			type ApiKeyResponse = { key?: string };
			const result = await request<ApiKeyResponse>(`/api/users/${encodeURIComponent(memberId)}/api-key`, {
				method: "POST",
			});
			const key = result?.key;
			if (!key) throw new Error("No API key returned");
			return key;
		},

		async generateUsername(): Promise<string> {
			const result = await request<{ username: string }>("/api/users/generate-username");
			return result.username;
		},

		async listChats(organizationId: string): Promise<Chat[]> {
			const result = await request<Chat[]>(`/api/chats?organizationId=${encodeURIComponent(organizationId)}`);
			return Array.isArray(result) ? result : [];
		},

		async getChatDetail(chatId: string): Promise<Chat> {
			return request<Chat>(`/api/chats/${encodeURIComponent(chatId)}`);
		},

		async createChat(body: {
			organizationId: string;
			userAId: string;
			userBId: string;
		}): Promise<Chat & { created?: boolean }> {
			return request<Chat & { created?: boolean }>("/api/chats", {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		async getS2ChatAccess(chatId: string, mode: "read" | "read-write"): Promise<S2ChatAccess> {
			return request<S2ChatAccess>(`/api/chats/${encodeURIComponent(chatId)}/s2-access`, {
				method: "POST",
				body: JSON.stringify({ mode }),
			});
		},

		async signChatMessage(
			chatId: string,
			body: {
				clientMessageId: string;
				contentSha256: string;
			},
		): Promise<ChatMessageSignature> {
			return request<ChatMessageSignature>(`/api/chats/${encodeURIComponent(chatId)}/message-signature`, {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		async updateChatPresence(
			chatId: string,
			body: {
				clientId: string;
				kind: ChatPresenceKind;
				state: ChatPresenceState;
			},
		): Promise<ChatPresence> {
			return request<ChatPresence>(`/api/chats/${encodeURIComponent(chatId)}/presence`, {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		async clearChatPresence(
			chatId: string,
			clientId: string,
		): Promise<{ chatId: string; clientId: string; cleared: boolean }> {
			return request<{ chatId: string; clientId: string; cleared: boolean }>(
				`/api/chats/${encodeURIComponent(chatId)}/presence/${encodeURIComponent(clientId)}`,
				{ method: "DELETE" },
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
