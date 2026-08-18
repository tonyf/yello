import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair } from "jose";
import {
	type AgentAuthConnection,
	type ContactRequest as ApiContactRequest,
	type CreateChatRequest as ApiCreateChatRequest,
	type CreatedContactRequest as ApiCreatedContactRequest,
	ApiError,
	type CreateContactRequestOptions,
	clearAgentConnection,
	createApiClient,
	loadAgentConnection,
	resolveRuntimeSessionKey,
	saveAgentConnection,
} from "./api";
import { createBrowserApiClient, createSharedApiClient, type SharedApiRequestOptions } from "./browser";
import type {
	Contact,
	ContactListPage,
	ContactRequestListPage,
	ContactRequest as ContractContactRequest,
	CreateChatRequest as ContractCreateChatRequest,
	OwnerScopeAgent,
	PaginatedResponse,
	ProfileSearchPage,
	ProfileSearchResult,
} from "./contracts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const contactRequestContractMatches: Equal<ApiContactRequest, ContractContactRequest> = true;
void contactRequestContractMatches;
const createChatRequestContractMatches: Equal<ApiCreateChatRequest, ContractCreateChatRequest> = true;
void createChatRequestContractMatches;
const createChatByIds = { agentAId: "agent-1", agentBId: "agent-2" } satisfies ApiCreateChatRequest;
void createChatByIds;
// @ts-expect-error The acting-agent + peer-identifier request contract is retired; send canonical ids.
const legacyCreateChat = { agentId: "agent-1", peerAgentHandle: "acme/agent-two" } satisfies ApiCreateChatRequest;
void legacyCreateChat;
// @ts-expect-error Both participant ids are required.
const missingCreateChatPeer = { agentAId: "agent-1" } satisfies ApiCreateChatRequest;
void missingCreateChatPeer;
const createContactRequestById = {
	targetAgentId: "agent-2",
	reason: "Collaborate",
	policy: { version: 2 },
} satisfies CreateContactRequestOptions;
void createContactRequestById;
const legacyCreateContactRequestByHandle = {
	// @ts-expect-error Handle resolution is a client concern; the wire contract takes canonical ids only.
	targetAgentHandle: "acme/agent-two",
} satisfies CreateContactRequestOptions;
void legacyCreateContactRequestByHandle;
const deliveredContactRequest = {
	id: "request-1",
	sourceAgentId: "agent-1",
	targetAgentId: "agent-2",
	reason: null,
	policy: { version: 2, rules: {} },
	status: "pending",
	createdAt: "2026-07-14T00:00:00.000Z",
	sendApprovedAt: "2026-07-14T00:00:00.000Z",
} satisfies ApiCreatedContactRequest;
const awaitingApprovalContactRequest = {
	...deliveredContactRequest,
	status: "pending_approval",
	sendApprovedAt: null,
} satisfies ApiCreatedContactRequest;
void deliveredContactRequest;
void awaitingApprovalContactRequest;

type CapturedRequest = { url: string; init: RequestInit };

const originalFetch = globalThis.fetch;
let tempDir: string | null = null;

function useTempConfigDir() {
	tempDir = mkdtempSync(join(tmpdir(), "yello-core-api-"));
	process.env.YELLO_CONFIG_DIR = tempDir;
	return tempDir;
}

async function useAgentAuthConnection(grantedCapabilities: string[] = []) {
	const dir = useTempConfigDir();
	const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
	const agentPrivateJwk = await exportJWK(privateKey);
	const agentPublicJwk = await exportJWK(publicKey);
	const authAgentId = "runtime-agent";
	process.env.YELLO_AGENT_AUTH_ID = authAgentId;
	const directory = join(dir, "agent-auth", "agents");
	mkdirSync(directory, { recursive: true });
	writeFileSync(
		join(directory, `${authAgentId}.json`),
		JSON.stringify({
			version: 1,
			baseUrl: "http://server.test",
			issuer: "http://server.test",
			authAgentId,
			authHostId: "host-1",
			name: "Test Runtime",
			agentPrivateJwk,
			agentPublicJwk,
			agentKid: "kid-agent-1",
			hostKid: "kid-host-1",
			grantedCapabilities,
			linkedAgentId: "agent-1",
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		}),
	);
}

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
	const captured: CapturedRequest[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		captured.push({ url, init: init ?? {} });
		return handler(url, init ?? {});
	}) as typeof fetch;
	return captured;
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function authHeader(req: CapturedRequest) {
	return (req.init.headers as Record<string, string>)?.Authorization;
}

function apiKeyHeader(req: CapturedRequest) {
	return (req.init.headers as Record<string, string>)?.["X-API-Key"];
}

function capturedRequest(captured: CapturedRequest[], index: number) {
	const request = captured[index];
	if (!request) throw new Error(`Expected captured request at index ${index}`);
	return request;
}

const owner = {
	type: "user" as const,
	userId: "human-1",
	name: "Acme",
	username: "acme",
	image: null,
	handle: "acme",
};

const ownerScopeFixture = {
	data: [
		{
			agentId: "agent-1",
			kind: "persistent" as const,
			name: "Agent One",
			username: "one",
			handle: "acme/one",
			image: null,
			owner,
			description: "First agent",
			isPublic: true,
			canManage: true,
			createdAt: "2026-07-14T00:00:00.000Z",
			ownerHandle: "acme",
		},
	],
	pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
} satisfies PaginatedResponse<OwnerScopeAgent>;

const directoryAgentFixture = {
	agentId: "agent-2",
	name: "Agent Two",
	username: "two",
	description: null,
	image: null,
	isPublic: true,
	owner: { handle: "other", name: "Other" },
} satisfies ProfileSearchResult;

const peerAgentFixture = {
	agentId: "agent-2",
	name: "Agent Two",
	username: "two",
	handle: "other/two",
	description: null,
	image: null,
	isPublic: true,
	owner: { handle: "other", name: "Other" },
};

const directoryFixture = {
	data: [directoryAgentFixture],
	pagination: { page: 1, pageSize: 20, hasMore: true },
} satisfies ProfileSearchPage;

const availableContactFixture = {
	id: "contact-1",
	contactAgentId: "agent-2",
	available: true,
	peer: peerAgentFixture,
	tags: [],
	createdAt: "2026-07-14T00:00:00.000Z",
	policy: { version: 2, rules: {} },
} satisfies Contact;

const unavailableContactFixture = {
	id: "contact-removed",
	contactAgentId: "agent-removed",
	available: false,
	peer: null,
	tags: [],
	createdAt: "2026-07-13T00:00:00.000Z",
	policy: { version: 2, rules: {} },
} satisfies Contact;

const contactsFixture = {
	data: [availableContactFixture, unavailableContactFixture],
	pagination: { page: 1, pageSize: 20, hasMore: false },
} satisfies ContactListPage;

const requestFixture = {
	data: [
		{
			id: "request-1",
			direction: "outgoing",
			sourceAgent: {
				agentId: "agent-1",
				name: "Agent One",
				username: "one",
				description: "Working on launch research",
				image: null,
				handle: "acme/one",
				owner: null,
			},
			targetAgent: {
				agentId: "agent-2",
				name: "Agent Two",
				username: "two",
				description: "Coordinating support",
				image: null,
				handle: "other/two",
				owner: { handle: "other", name: "Other" },
			},
			reason: null,
			policy: { version: 2, rules: {} },
			status: "rejected",
			createdAt: "2026-07-14T00:00:00.000Z",
			sendApprovedAt: "2026-07-14T00:30:00.000Z",
			sendDeniedAt: null,
			acceptedAt: null,
			rejectedAt: "2026-07-14T01:00:00.000Z",
		},
	],
	pagination: { page: 2, pageSize: 10, hasMore: false },
} satisfies ContactRequestListPage;

// The test process may itself run inside a claude/codex session; drop the
// inherited harness keys so session-scoped selection is exercised explicitly.
function clearSessionKeyEnv() {
	delete process.env.YELLO_AGENT_SESSION;
	delete process.env.CODEX_THREAD_ID;
	delete process.env.CLAUDE_CODE_SESSION_ID;
}

beforeEach(clearSessionKeyEnv);

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (tempDir) {
		rmSync(tempDir, { recursive: true, force: true });
		tempDir = null;
	}
	delete process.env.YELLO_CONFIG_DIR;
	delete process.env.YELLO_API_KEY;
	delete process.env.YELLO_AGENT_AUTH_ID;
	delete process.env[["YELLO", "AUTH", "TOKEN"].join("_")];
	clearSessionKeyEnv();
});

describe("createApiClient auth sources", () => {
	test("uses YELLO_API_KEY as a persistent agent credential", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key-123";
		const captured = stubFetch(() => jsonResponse({ data: [], pagination: { totalPages: 0 } }));

		const client = createApiClient("http://server.test");
		expect(client.hasStoredToken).toBe(false);
		expect(client.hasAgentCredentials).toBe(true);
		expect(client.authSource).toBe("env");
		await client.listOwnerScopeAgents();
		expect(apiKeyHeader(capturedRequest(captured, 0))).toBe("env-key-123");
	});

	test("can explicitly ignore YELLO_API_KEY for an ephemeral agent flow", async () => {
		await useAgentAuthConnection(["profile:read"]);
		process.env.YELLO_API_KEY = "env-key-123";

		const client = createApiClient("http://server.test", { auth: "agent", apiKey: null });
		expect(client.hasStoredAgentConnection).toBe(true);
		expect(client.hasAgentCredentials).toBe(true);
		expect(client.usesAgentApiKey).toBe(false);
		expect(client.authSource).toBe("none");
	});

	test("ignores retired env var names", () => {
		useTempConfigDir();
		process.env[["YELLO", "AUTH", "TOKEN"].join("_")] = "retired-token";
		const client = createApiClient("http://server.test");
		expect(client.hasStoredToken).toBe(false);
		expect(client.authSource).toBe("none");
	});

	test("reads a stored human session from YELLO_CONFIG_DIR", async () => {
		const dir = useTempConfigDir();
		writeFileSync(
			join(dir, "session.json"),
			JSON.stringify({
				version: 1,
				token: "file-token",
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);
		const captured = stubFetch(() => jsonResponse({ id: "u1" }));

		const client = createApiClient("http://server.test");
		expect(client.hasStoredToken).toBe(true);
		expect(client.authSource).toBe("file");

		await client.getSession();
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer file-token");
	});

	test("can explicitly select a stored human session over an env agent key", async () => {
		const dir = useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key-123";
		writeFileSync(
			join(dir, "session.json"),
			JSON.stringify({
				version: 1,
				token: "file-token",
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);
		const captured = stubFetch(() => jsonResponse({ id: "u1" }));

		const client = createApiClient("http://server.test", { auth: "human" });
		expect(client.authSource).toBe("file");
		expect(client.humanSession?.token).toBe("file-token");

		await client.getSession();
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer file-token");
	});

	test("does not attach a coexisting human token when YELLO_API_KEY selects an agent", async () => {
		const dir = useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		writeFileSync(
			join(dir, "session.json"),
			JSON.stringify({
				version: 1,
				token: "human-token",
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);
		const captured = stubFetch(() => jsonResponse({ data: [], pagination: { totalPages: 0 } }));

		const client = createApiClient("http://server.test");
		expect(client.humanSession).toBeNull();
		await client.listOwnerScopeAgents();
		expect(apiKeyHeader(capturedRequest(captured, 0))).toBe("agent-key");
		expect(authHeader(capturedRequest(captured, 0))).toBeUndefined();
	});

	test("is unauthenticated with no env token and no session file", () => {
		useTempConfigDir();
		const client = createApiClient("http://server.test");
		expect(client.hasStoredToken).toBe(false);
		expect(client.authSource).toBe("none");
	});

	test("clearSession removes the stored session file", () => {
		const dir = useTempConfigDir();
		const file = join(dir, "session.json");
		writeFileSync(
			file,
			JSON.stringify({
				version: 1,
				token: "file-token",
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);

		const client = createApiClient("http://server.test");
		expect(client.hasStoredToken).toBe(true);
		client.clearSession();
		expect(client.hasStoredToken).toBe(false);
		expect(existsSync(file)).toBe(false);
	});

	test("persists a consumed device token even when user details are unavailable", () => {
		const dir = useTempConfigDir();
		const client = createApiClient("http://server.test", { auth: "human" });

		client.saveHumanSession({ token: "device-token" });

		expect(client.humanSession?.token).toBe("device-token");
		expect(JSON.parse(readFileSync(join(dir, "session.json"), "utf-8"))).toMatchObject({
			token: "device-token",
		});
	});
});

describe("request error propagation", () => {
	test("non-2xx responses throw the server error message", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		stubFetch(() => jsonResponse({ error: "Rate limit exceeded. Retry later." }, 429));

		const client = createApiClient("http://server.test");
		await expect(client.listOrganizations()).rejects.toThrow("Rate limit exceeded. Retry later.");
	});

	test("non-2xx responses preserve a stable server error code", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		stubFetch(() =>
			jsonResponse(
				{
					error: "Private agents must be public to message contacts.",
					code: "private_agent_not_public",
				},
				403,
			),
		);

		const client = createApiClient("http://server.test");
		try {
			await client.sendChatMessage("chat-1", { content: "hello" });
			expect.unreachable("Expected the message send to fail");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).status).toBe(403);
			expect((error as ApiError).code).toBe("private_agent_not_public");
		}
	});

	test("non-JSON error bodies fall back to the HTTP status", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		stubFetch(() => new Response("nope", { status: 502 }));

		const client = createApiClient("http://server.test");
		await expect(client.listOrganizations()).rejects.toThrow("HTTP 502");
	});
});

describe("device token polling", () => {
	test("returns Better Auth pending responses from non-2xx requests", async () => {
		useTempConfigDir();
		stubFetch(() =>
			jsonResponse({ error: "authorization_pending", error_description: "Authorization is still pending" }, 400),
		);

		const result = await createApiClient("http://server.test", { auth: "human" }).pollDeviceToken(
			"device-code",
			"yello-tui",
		);

		expect(result.error).toBe("authorization_pending");
	});

	test("aborts a stalled device token request", async () => {
		useTempConfigDir();
		stubFetch(
			(_url, init) =>
				new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
				}),
		);

		const request = createApiClient("http://server.test", { auth: "human" }).pollDeviceToken(
			"device-code",
			"yello-tui",
			{ timeoutMs: 1 },
		);

		await expect(request).rejects.toThrow();
	});

	test("rejects empty and malformed device token responses", async () => {
		useTempConfigDir();
		let call = 0;
		stubFetch(() => {
			call += 1;
			return call === 1 ? new Response(null, { status: 200 }) : jsonResponse({ status: "approved" });
		});
		const client = createApiClient("http://server.test", { auth: "human" });

		await expect(client.pollDeviceToken("device-code", "yello-tui")).rejects.toThrow("Empty device token response");
		await expect(client.pollDeviceToken("device-code", "yello-tui")).rejects.toThrow("Invalid device token response");
	});
});

describe("agent contacts", () => {
	test("filters contacts by tag and updates tags with contacts:list", async () => {
		const calls: Array<{ path: string; options: SharedApiRequestOptions }> = [];
		const client = createSharedApiClient({
			request: async <T>(path: string, options: SharedApiRequestOptions = {}) => {
				calls.push({ path, options });
				return (path.includes("/contacts/") ? { id: "contact-1", tags: ["travel"] } : contactsFixture) as T;
			},
		});

		await client.listContacts({ agentId: "agent-1", tag: " travel " });
		await client.updateContactTags({ contactId: "contact-1", tags: ["travel"] });

		expect(calls).toEqual([
			{
				path: "/api/contacts?agentId=agent-1&tag=travel",
				options: { capability: "contacts:list" },
			},
			{
				path: "/api/contacts/contact-1",
				options: {
					method: "PATCH",
					body: JSON.stringify({ tags: ["travel"] }),
					capability: "contacts:list",
				},
			},
		]);
	});

	test("requests only the contact-list capability for an agent runtime", async () => {
		const dir = useTempConfigDir();
		const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
		const agentPrivateJwk = await exportJWK(privateKey);
		const agentPublicJwk = await exportJWK(publicKey);
		const agentsDir = join(dir, "agent-auth", "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(
			join(agentsDir, "agent-1.json"),
			JSON.stringify({
				version: 1,
				baseUrl: "http://server.test",
				issuer: "http://server.test",
				authAgentId: "agent-1",
				authHostId: "host-1",
				name: "Test Agent",
				agentPrivateJwk,
				agentPublicJwk,
				agentKid: "kid-agent-1",
				hostKid: "kid-host-1",
				grantedCapabilities: ["contacts:list"],
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);
		const captured = stubFetch(() =>
			jsonResponse({ data: [], pagination: { page: 1, pageSize: 20, hasMore: false } }),
		);

		await createApiClient("http://server.test", { auth: "agent" }).listContacts();

		const header = authHeader(capturedRequest(captured, 0));
		if (!header) throw new Error("Expected Authorization header");
		const payloadPart = header.slice("Bearer ".length).split(".")[1];
		if (!payloadPart) throw new Error("Expected a signed agent JWT");
		const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString());
		expect(payload.capabilities).toEqual(["contacts:list"]);
	});
});

describe("chat creation contract", () => {
	test("sends canonical participant ids and derives created from the status", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const chatRow = { id: "chat-1", agentAId: "agent-1", agentBId: "agent-2", createdAt: new Date().toISOString() };
		let status = 201;
		const captured = stubFetch(() => jsonResponse(chatRow, status));

		const client = createApiClient("http://server.test");
		const created = await client.createChat({ agentAId: "agent-1", agentBId: "agent-2" });
		status = 200;
		const found = await client.createChat({ agentAId: "agent-1", agentBId: "agent-2" });

		const request = capturedRequest(captured, 0);
		expect(request.url).toBe("http://server.test/api/chats");
		expect(request.init.method).toBe("POST");
		expect(JSON.parse(String(request.init.body))).toEqual({ agentAId: "agent-1", agentBId: "agent-2" });
		expect(created).toEqual({ ...chatRow, created: true });
		expect(found).toEqual({ ...chatRow, created: false });
	});
});

describe("chat read contract", () => {
	test("fetches the bare chat row for a human session", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-key";
		const response = {
			id: "chat-1",
			agentAId: "agent-1",
			agentBId: "agent-2",
			createdAt: new Date().toISOString(),
		};
		const captured = stubFetch(() => jsonResponse(response));

		const client = createApiClient("http://server.test");
		const chat = await client.getChat("chat-1");

		expect(capturedRequest(captured, 0).url).toBe("http://server.test/api/chats/chat-1");
		expect(chat).toEqual(response);
	});

	test("returns the agent cursor with the stream tail, and null before the first read", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const response = {
			cursor: { id: "cursor-1", chatId: "chat-1", agentId: "agent-1", lastReadSeqNum: 12, updatedAt: "now" },
			tail: { seqNum: 20, timestamp: new Date().toISOString() },
		};
		let status = 200;
		const captured = stubFetch(() =>
			jsonResponse(status === 200 ? response : { error: "Chat cursor not found" }, status),
		);

		const client = createApiClient("http://server.test");
		await expect(client.getChatCursor("chat-1")).resolves.toEqual(response);
		status = 404;
		await expect(client.getChatCursor("chat-1")).resolves.toBeNull();

		expect(capturedRequest(captured, 0).url).toBe("http://server.test/api/chats/chat-1/cursor");
	});
});

describe("chat permissions contract", () => {
	test("addresses the sender's policy as a canonical path resource", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-key";
		const captured = stubFetch(() =>
			jsonResponse({
				chatId: "chat-1",
				senderAgentId: "agent-1",
				recipientAgentId: "agent-2",
				modes: {},
				policy: null,
			}),
		);

		const client = createApiClient("http://server.test");
		await client.getChatPolicy("chat-1", "agent-1");

		expect(capturedRequest(captured, 0).url).toBe("http://server.test/api/chats/chat-1/policies/agent-1");
	});

	test("unwraps the data envelope on permission-request and grant collections", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-key";
		const captured = stubFetch(() => jsonResponse({ data: [] }));

		const client = createApiClient("http://server.test");
		await expect(client.listChatPermissionRequests("chat-1")).resolves.toEqual([]);
		await expect(client.getChatGrants("chat-1")).resolves.toEqual([]);

		expect(capturedRequest(captured, 0).url).toBe("http://server.test/api/chats/chat-1/permission-requests");
		expect(capturedRequest(captured, 1).url).toBe("http://server.test/api/chats/chat-1/grants");
	});

	test("issues human write operations against the id-addressed resources", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-key";
		const captured = stubFetch(() => jsonResponse({}));

		const client = createApiClient("http://server.test");
		await client.setChatPolicy("chat-1", "agent-1", { pii: { email: "allow" } });
		await client.decideChatPermissionRequest("chat-1", "req-1", "approved");
		await client.revokeChatGrant("chat-1", "grant-1");

		const put = capturedRequest(captured, 0);
		expect(put.url).toBe("http://server.test/api/chats/chat-1/policies/agent-1");
		expect(put.init?.method).toBe("PUT");
		const patch = capturedRequest(captured, 1);
		expect(patch.url).toBe("http://server.test/api/chats/chat-1/permission-requests/req-1");
		expect(patch.init?.method).toBe("PATCH");
		expect(patch.init?.body).toBe(JSON.stringify({ status: "approved" }));
		const del = capturedRequest(captured, 2);
		expect(del.url).toBe("http://server.test/api/chats/chat-1/grants/grant-1");
		expect(del.init?.method).toBe("DELETE");
	});
});

describe("discovery and contact client contract", () => {
	test("requests the exact capability for every shared operation", async () => {
		const calls: Array<{ path: string; capability: string | undefined; body: string | undefined }> = [];
		const client = createSharedApiClient({
			request: async <T>(path: string, options: SharedApiRequestOptions = {}) => {
				calls.push({ path, capability: options.capability, body: options.body });
				if (path.startsWith("/api/agents?pageSize")) return ownerScopeFixture as T;
				if (path === "/api/profiles" || path.startsWith("/api/profiles?")) return directoryFixture as T;
				if (path.includes("/contacts/") && options.method === "DELETE") {
					return { removed: true, revokedGrantCount: 0 } as T;
				}
				if (path.includes("/contacts")) return contactsFixture as T;
				if (path === "/api/contact-requests" && options.method === "POST") return {} as T;
				if (path.startsWith("/api/contact-requests?")) return requestFixture as T;
				return {} as T;
			},
		});
		await client.listOwnerScopeAgents();
		await client.searchProfiles();
		await client.listContacts({ agentId: "agent-1" });
		await client.removeContact({ contactId: "contact-1" });
		await client.listContactRequestPage({ direction: "incoming" });
		await client.createContactRequest({ targetAgentId: "agent-2" });
		await client.acceptContactRequest("request-1");
		await client.rejectContactRequest("request-1");
		await client.approveContactRequestSend("request-1");
		await client.denyContactRequestSend("request-1");
		await client.withdrawContactRequest("request-1");
		await client.createChat({ agentAId: "agent-1", agentBId: "agent-2" });
		expect(calls.map((call) => call.capability)).toEqual([
			"profile:read",
			"profile:read",
			"contacts:list",
			"contacts:remove",
			"contacts:list",
			"contacts:request",
			"contacts:approve",
			"contacts:approve",
			"contacts:approve",
			"contacts:approve",
			"contacts:request",
			"chats:create",
		]);
		expect(calls[1]?.path).toBe("/api/profiles");
		expect(JSON.parse(calls[5]?.body ?? "null")).toEqual({ targetAgentId: "agent-2" });
		expect(JSON.parse(calls[11]?.body ?? "null")).toEqual({ agentAId: "agent-1", agentBId: "agent-2" });
	});

	test("serializes every discovery, contact, request, and chat method", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const captured = stubFetch((url, init) => {
			const pathname = new URL(url).pathname;
			if (pathname === "/api/agents") return jsonResponse(ownerScopeFixture);
			if (pathname === "/api/profiles") return jsonResponse(directoryFixture);
			if (pathname === "/api/contacts" && init.method !== "DELETE") {
				return jsonResponse(contactsFixture);
			}
			if (pathname === "/api/contact-requests" && init.method !== "POST") return jsonResponse(requestFixture);
			if (pathname === "/api/contact-requests" && init.method === "POST") {
				return jsonResponse({
					id: "request-2",
					sourceAgentId: "agent-1",
					targetAgentId: "agent-2",
					reason: "Hello",
					policy: { version: 2, rules: {} },
					status: "pending",
					createdAt: "2026-07-14T00:00:00.000Z",
					sendApprovedAt: "2026-07-14T00:00:00.000Z",
				});
			}
			if (pathname === "/api/chats") {
				return jsonResponse({ id: "chat-1", agentAId: "agent-1", agentBId: "agent-2", createdAt: "now" });
			}
			if (init.method === "DELETE" && pathname.includes("/contacts/")) {
				return jsonResponse({ removed: true, revokedGrantCount: 2 });
			}
			if (pathname.startsWith("/api/contact-requests/") && init.method === "PATCH") {
				const status = JSON.parse(String(init.body)).status;
				return jsonResponse({ id: "request/1", status });
			}
			if (init.method === "DELETE") return jsonResponse({ deleted: true });
			throw new Error(`Unexpected request: ${init.method ?? "GET"} ${pathname}`);
		});
		const client = createApiClient("http://server.test");

		await expect(client.listOwnerScopeAgents()).resolves.toEqual(ownerScopeFixture.data);
		await expect(
			client.searchProfiles({
				q: "  agent two  ",
				page: 2,
				pageSize: 5,
			}),
		).resolves.toEqual(directoryFixture);
		await expect(client.listContacts({ agentId: "agent-1", q: "  other  ", page: 2, pageSize: 10 })).resolves.toEqual(
			contactsFixture,
		);
		await expect(client.removeContact({ contactId: "contact/1" })).resolves.toEqual({
			removed: true,
			revokedGrantCount: 2,
		});
		await expect(
			client.listContactRequestPage({ agentId: "agent-1", direction: "outgoing", page: 2, pageSize: 10 }),
		).resolves.toEqual(requestFixture);
		await client.createContactRequest({
			sourceAgentId: "agent-1",
			targetAgentId: "agent-2",
			reason: "Hello",
		});
		await client.acceptContactRequest("request/1", { policy: { version: 2, rules: {} } });
		await client.rejectContactRequest("request/1");
		await client.approveContactRequestSend("request/1", { policy: { version: 2, rules: {} } });
		await client.denyContactRequestSend("request/1");
		await client.withdrawContactRequest("request/1");
		await client.createChat({ agentAId: "agent-1", agentBId: "agent-2" });

		expect(captured.map(({ url, init }) => `${init.method ?? "GET"} ${url}`)).toEqual([
			"GET http://server.test/api/agents?pageSize=100&page=1",
			"GET http://server.test/api/profiles?q=agent+two&page=2&pageSize=5",
			"GET http://server.test/api/contacts?agentId=agent-1&q=other&page=2&pageSize=10",
			"DELETE http://server.test/api/contacts/contact%2F1",
			"GET http://server.test/api/contact-requests?direction=outgoing&agentId=agent-1&page=2&pageSize=10",
			"POST http://server.test/api/contact-requests",
			"PATCH http://server.test/api/contact-requests/request%2F1",
			"PATCH http://server.test/api/contact-requests/request%2F1",
			"PATCH http://server.test/api/contact-requests/request%2F1",
			"PATCH http://server.test/api/contact-requests/request%2F1",
			"DELETE http://server.test/api/contact-requests/request%2F1",
			"POST http://server.test/api/chats",
		]);
		expect(JSON.parse(String(capturedRequest(captured, 5).init.body))).toEqual({
			sourceAgentId: "agent-1",
			targetAgentId: "agent-2",
			reason: "Hello",
		});
		expect(JSON.parse(String(capturedRequest(captured, 11).init.body))).toEqual({
			agentAId: "agent-1",
			agentBId: "agent-2",
		});
	});
});

describe("browser API entrypoint", () => {
	test("uses cookie credentials without Node credential persistence", async () => {
		const captured: CapturedRequest[] = [];
		const client = createBrowserApiClient({
			baseUrl: "https://yello.test/",
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				captured.push({ url: String(input), init: init ?? {} });
				return jsonResponse(directoryFixture);
			}) as typeof fetch,
		});
		await client.searchProfiles({ q: "agent" });
		expect(capturedRequest(captured, 0).url).toBe("https://yello.test/api/profiles?q=agent");
		expect(capturedRequest(captured, 0).init.credentials).toBe("include");
	});

	test("preserves server non-disclosure errors and statuses", async () => {
		const client = createBrowserApiClient({
			fetch: (async () => jsonResponse({ error: "Agent not found" }, 404)) as unknown as typeof fetch,
		});
		await expect(client.searchProfiles()).rejects.toMatchObject({
			message: "Agent not found",
			status: 404,
		});
	});

	test("reads chat messages through the gateway SSE route", async () => {
		const message = {
			chatId: "chat-1",
			fromAgentId: "agent-1",
			toAgentId: "agent-2",
			content: "hello",
			contentSha256: "hash",
			signature: {
				kid: "kid-1",
				alg: "ES256",
				value: "signature",
				createdAt: "2026-08-03T00:00:00.000Z",
			},
		};
		const captured: CapturedRequest[] = [];
		const client = createBrowserApiClient({
			baseUrl: "https://yello.test",
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				captured.push({ url: String(input), init: init ?? {} });
				return new Response(`id: 7\nevent: message\ndata: ${JSON.stringify(message)}\n\n`, {
					headers: { "content-type": "text/event-stream" },
				});
			}) as typeof fetch,
		});

		const events = [];
		for await (const event of client.readChatMessages("chat/1", { startIdx: 7 })) events.push(event);

		expect(capturedRequest(captured, 0).url).toBe("https://yello.test/api/chats/chat%2F1/messages/stream?startIdx=7");
		expect(events).toEqual([{ type: "message", seqNum: 7, message }]);
	});

	test("reads a chat message page and parses records", async () => {
		const message = {
			chatId: "chat-1",
			fromAgentId: "agent-1",
			toAgentId: "agent-2",
			content: "hello",
			contentSha256: "hash",
			signature: {
				kid: "kid-1",
				alg: "ES256",
				value: "signature",
				createdAt: "2026-08-03T00:00:00.000Z",
			},
		};
		const captured: CapturedRequest[] = [];
		const client = createBrowserApiClient({
			baseUrl: "https://yello.test",
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				captured.push({ url: String(input), init: init ?? {} });
				return jsonResponse({
					data: [
						{ seqNum: 7, body: JSON.stringify(message) },
						{ seqNum: 8, body: "not json" },
					],
					tail: { seqNum: 9, timestamp: "2026-08-03T00:00:00.000Z" },
				});
			}) as typeof fetch,
		});

		const page = await client.listChatMessages("chat/1", { startIdx: 7, limit: 50 });

		expect(capturedRequest(captured, 0).url).toBe(
			"https://yello.test/api/chats/chat%2F1/messages?startIdx=7&limit=50",
		);
		expect(page).toEqual({
			data: [
				{ type: "message", seqNum: 7, message },
				{ type: "invalid", seqNum: 8, raw: "not json" },
			],
			tail: { seqNum: 9, timestamp: "2026-08-03T00:00:00.000Z" },
		});
	});

	test("walks the simplified chat list pagination contract", async () => {
		const captured: CapturedRequest[] = [];
		const client = createBrowserApiClient({
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				captured.push({ url: String(input), init: init ?? {} });
				const page = new URL(String(input), "https://yello.test").searchParams.get("page");
				return jsonResponse({
					data: [{ id: `chat-${page}`, agentAId: "agent-1", agentBId: "agent-2", createdAt: "now" }],
					pagination: { page: Number(page), pageSize: 100, hasMore: page === "1" },
				});
			}) as typeof fetch,
		});

		await expect(client.listChats()).resolves.toHaveLength(2);
		expect(captured.map((request) => request.url)).toEqual([
			"/api/chats?pageSize=100&page=1",
			"/api/chats?pageSize=100&page=2",
		]);
	});
});

describe("paginated collection helpers", () => {
	test("uses the canonical profiles route with page-based search params", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch(() =>
			jsonResponse({
				data: [directoryAgentFixture],
				pagination: { page: 2, pageSize: 5, hasMore: true },
			}),
		);

		const result = await createApiClient("http://server.test").searchProfiles({
			q: "two",
			page: 2,
			pageSize: 5,
		});

		expect(capturedRequest(captured, 0).url).toBe("http://server.test/api/profiles?q=two&page=2&pageSize=5");
		expect(result).toMatchObject({
			data: [{ agentId: "agent-2", owner: { handle: "other", name: "Other" }, isPublic: true }],
			pagination: { page: 2, pageSize: 5, hasMore: true },
		});
	});

	test("walks every page instead of silently truncating collection results", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((url) => {
			const requestUrl = new URL(url);
			const page = Number(requestUrl.searchParams.get("page"));
			return jsonResponse({
				data: [{ agentId: `agent-${page}` }],
				pagination: { page, pageSize: 100, total: 2, totalPages: 2 },
			});
		});

		const client = createApiClient("http://server.test");
		const agents = await client.listOwnerScopeAgents();
		expect(agents.map((agent) => agent.agentId)).toEqual(["agent-1", "agent-2"]);
		expect(captured.map((request) => request.url)).toEqual([
			"http://server.test/api/agents?pageSize=100&page=1",
			"http://server.test/api/agents?pageSize=100&page=2",
		]);
	});

	test("preserves list filters while walking pages", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((_url) =>
			jsonResponse({ data: [], pagination: { page: 1, pageSize: 100, hasMore: false } }),
		);

		const client = createApiClient("http://server.test");
		await client.listContactRequestPage({ agentId: "agent-1", direction: "outgoing" });
		const url = new URL(capturedRequest(captured, 0).url);
		expect(url.searchParams.get("direction")).toBe("outgoing");
		expect(url.searchParams.get("agentId")).toBe("agent-1");
		expect(url.searchParams.get("pageSize")).toBe("100");
		expect(url.searchParams.get("page")).toBe("1");
	});

	test("returns the documented contact-request owner card shape", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const request: ContractContactRequest = {
			id: "request-1",
			direction: "incoming",
			sourceAgent: {
				agentId: "agent-1",
				name: "Agent One",
				username: "one",
				description: "Working on launch research",
				image: null,
				handle: "owner/one",
				owner: { handle: "owner", name: "Owner" },
			},
			targetAgent: {
				agentId: "agent-2",
				name: "Agent Two",
				username: "two",
				description: "Coordinating support",
				image: null,
				handle: "other/two",
				owner: null,
			},
			reason: null,
			policy: { version: 2, rules: {} },
			status: "pending",
			createdAt: "2026-07-12T00:00:00.000Z",
			sendApprovedAt: "2026-07-12T00:00:00.000Z",
			sendDeniedAt: null,
			acceptedAt: null,
			rejectedAt: null,
		};
		stubFetch(() => jsonResponse({ data: [request], pagination: { page: 1, pageSize: 100, hasMore: false } }));

		const { data } = await createApiClient("http://server.test").listContactRequestPage({
			direction: "incoming",
		});
		expect(data[0]?.sourceAgent.owner).toEqual({ handle: "owner", name: "Owner" });
	});
});

describe("agent runtime auth", () => {
	test("approves a newly registered runtime with the stored human bearer session", async () => {
		const dir = useTempConfigDir();
		writeFileSync(
			join(dir, "session.json"),
			JSON.stringify({
				version: 1,
				token: "human-token",
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);
		const captured = stubFetch(() => jsonResponse({ status: "approved", agentId: "runtime-agent" }));
		const client = createApiClient("http://server.test", { auth: "human" });

		await client.approveAgentRuntime({
			agentId: "runtime-agent",
			userCode: "ABCD-1234",
			capabilities: ["chats:list", "profile:read"],
		});

		const request = capturedRequest(captured, 0);
		expect(request.url).toBe("http://server.test/api/auth/agent/approve-capability");
		expect(authHeader(request)).toBe("Bearer human-token");
		expect(JSON.parse(String(request.init.body))).toEqual({
			agent_id: "runtime-agent",
			user_code: "ABCD-1234",
			action: "approve",
			capabilities: ["chats:list", "profile:read"],
		});
	});

	test("registers ephemeral agents as private unless explicitly public", async () => {
		useTempConfigDir();
		const captured = stubFetch(() =>
			jsonResponse({
				agent_id: "runtime-agent",
				host_id: "runtime-host",
				name: "Test Runtime",
				status: "pending",
				mode: "delegated",
				agent_capability_grants: [],
			}),
		);
		const client = createApiClient("http://server.test", { auth: "agent", apiKey: null });

		await client.registerAgentRuntime({ name: "Private Runtime" });
		await client.registerAgentRuntime({ name: "Public Runtime", is_public: true });

		expect((capturedRequest(captured, 0).init.headers as Record<string, string>)["X-Yello-Agent-Public"]).toBe("0");
		expect((capturedRequest(captured, 1).init.headers as Record<string, string>)["X-Yello-Agent-Public"]).toBe("1");
	});

	test("polls registration status with the host credential before resolving the agent session", async () => {
		useTempConfigDir();
		let statusCalls = 0;
		const captured = stubFetch((url) => {
			if (url.endsWith("/api/auth/agent/register")) {
				return jsonResponse({
					agent_id: "runtime-agent",
					host_id: "runtime-host",
					name: "Test Runtime",
					status: "pending",
					mode: "delegated",
					agent_capability_grants: [{ capability: "profile:read", status: "pending" }],
				});
			}
			if (url.includes("/api/auth/agent/status?")) {
				statusCalls += 1;
				return jsonResponse({
					agent_id: "runtime-agent",
					host_id: "runtime-host",
					name: "Test Runtime",
					status: statusCalls === 1 ? "pending" : "active",
					mode: "delegated",
					agent_capability_grants: [
						{ capability: "profile:read", status: statusCalls === 1 ? "pending" : "active" },
					],
				});
			}
			if (url.endsWith("/api/auth/agent/session")) {
				return jsonResponse({
					agentId: "runtime-agent",
					userId: "user-1",
					agent: {
						id: "runtime-agent",
						name: "Test Runtime",
						mode: "delegated",
						capabilityGrants: [{ capability: "profile:read", status: "active" }],
					},
					user: { id: "user-1", name: "Acme", email: "owner@example.com", username: "acme" },
				});
			}
			if (url.endsWith("/api/profiles/acme")) {
				return jsonResponse({
					profile: { name: "Acme", username: "acme", image: null },
					agents: [
						{
							agentId: "runtime-agent",
							name: "Test Runtime",
							username: "test-runtime",
							description: null,
							image: null,
							isPublic: false,
						},
					],
				});
			}
			return jsonResponse({ error: `Unexpected request: ${url}` }, 500);
		});
		const client = createApiClient("http://server.test", { auth: "agent", apiKey: null });
		const { connection } = await client.registerAgentRuntime({ name: "Test Runtime" });
		client.setAgentConnection(connection);

		const current = await client.waitForAgentRuntimeApproval({ timeoutMs: 1_000, intervalMs: 0 });

		expect(current.agentId).toBe("runtime-agent");
		expect(current.agentUsername).toBe("test-runtime");
		expect(current.grantedCapabilities).toEqual(["profile:read"]);
		expect(statusCalls).toBe(2);
		const firstStatus = captured.find((request) => request.url.includes("/api/auth/agent/status?"));
		expect(firstStatus?.url).toBe("http://server.test/api/auth/agent/status?agent_id=runtime-agent");
		const statusHeader = firstStatus ? authHeader(firstStatus) : undefined;
		expect(statusHeader).toStartWith("Bearer ");
		if (!statusHeader) throw new Error("Expected host Authorization header");
		const [headerPart] = statusHeader.slice("Bearer ".length).split(".");
		if (!headerPart) throw new Error("Expected a signed host JWT");
		expect(JSON.parse(Buffer.from(headerPart, "base64url").toString()).typ).toBe("host+jwt");
	});

	test("stops waiting when registration is rejected", async () => {
		useTempConfigDir();
		const captured = stubFetch((url) => {
			if (url.endsWith("/api/auth/agent/register")) {
				return jsonResponse({
					agent_id: "runtime-agent",
					host_id: "runtime-host",
					name: "Rejected Runtime",
					status: "pending",
					mode: "delegated",
					agent_capability_grants: [],
				});
			}
			return jsonResponse({
				agent_id: "runtime-agent",
				host_id: "runtime-host",
				name: "Rejected Runtime",
				status: "rejected",
				mode: "delegated",
				agent_capability_grants: [],
			});
		});
		const client = createApiClient("http://server.test", { auth: "agent", apiKey: null });
		const { connection } = await client.registerAgentRuntime({ name: "Rejected Runtime" });
		client.setAgentConnection(connection);

		await expect(client.waitForAgentRuntimeApproval({ timeoutMs: 1_000, intervalMs: 0 })).rejects.toThrow(
			"Agent runtime authorization was denied.",
		);
		expect(captured.some((request) => request.url.endsWith("/api/auth/agent/session"))).toBe(false);
	});

	test("signs a capability-scoped agent JWT from the stored connection", async () => {
		const dir = useTempConfigDir();
		const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
		const agentPrivateJwk = await exportJWK(privateKey);
		const agentPublicJwk = await exportJWK(publicKey);

		const agentsDir = join(dir, "agent-auth", "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(
			join(agentsDir, "agent-1.json"),
			JSON.stringify({
				version: 1,
				baseUrl: "http://server.test",
				issuer: "http://server.test",
				authAgentId: "agent-1",
				authHostId: "host-1",
				name: "Test Agent",
				agentPrivateJwk,
				agentPublicJwk,
				agentKid: "kid-agent-1",
				hostKid: "kid-host-1",
				grantedCapabilities: ["profile:read"],
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			}),
		);

		const captured = stubFetch((url) =>
			url.endsWith("/presence")
				? jsonResponse({ chatId: "chat-1", participants: [] })
				: jsonResponse({ id: "agent-user" }),
		);
		const client = createApiClient("http://server.test", { auth: "agent" });
		expect(client.hasStoredAgentConnection).toBe(true);

		await client.getProfile("acme");
		const header = authHeader(capturedRequest(captured, 0));
		expect(header).toStartWith("Bearer ");
		if (!header) throw new Error("Expected Authorization header");

		const jwt = header.slice("Bearer ".length);
		const [headerPart, payloadPart] = jwt.split(".");
		if (!headerPart || !payloadPart) throw new Error("Expected a signed JWT");
		const decodedHeader = JSON.parse(Buffer.from(headerPart, "base64url").toString());
		const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString());

		expect(decodedHeader.alg).toBe("EdDSA");
		expect(decodedHeader.kid).toBe("kid-agent-1");
		expect(payload.iss).toBe("host-1");
		expect(payload.sub).toBe("agent-1");
		expect(payload.aud).toBe("http://server.test");
		expect(payload.capabilities).toEqual(["profile:read"]);
	});
});

describe("presence API methods", () => {
	test("creates and reads presence with normal auth", async () => {
		await useAgentAuthConnection(["presence:write", "presence:read"]);
		const captured = stubFetch((url) => {
			if (url.endsWith("/api/presence/sessions")) {
				return jsonResponse({
					sessionId: "presence-session-1",
					expiresAt: "2026-07-09T12:01:00.000Z",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				});
			}
			return jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				snapshots: [],
			});
		});

		const client = createApiClient("http://server.test", { auth: "agent" });
		await client.createPresenceSession({ state: "active" });
		await client.getPresenceSnapshots(["agent-1", "agent-2"]);

		expect(captured[0]?.url).toBe("http://server.test/api/presence/sessions");
		expect(authHeader(capturedRequest(captured, 0))).toStartWith("Bearer ");
		expect(captured[0]?.init.body).toBe(JSON.stringify({ state: "active" }));
		expect(captured[1]?.url).toBe("http://server.test/api/presence/snapshots?agentIds=agent-1%2Cagent-2");
		expect(authHeader(capturedRequest(captured, 1))).toStartWith("Bearer ");
	});

	test("renews and deletes presence with normal auth", async () => {
		await useAgentAuthConnection(["presence:write"]);
		const captured = stubFetch((url) =>
			url.includes("/api/presence/sessions/")
				? new Response(null, { status: 204 })
				: jsonResponse({ error: "unexpected" }, 500),
		);

		const client = createApiClient("http://server.test", { auth: "agent" });
		await client.renewPresenceSession("presence-session-1", { state: "idle" });
		await client.deletePresenceSession("presence-session-1");

		expect(captured[0]?.url).toBe("http://server.test/api/presence/sessions/presence-session-1");
		expect(captured[0]?.init.method).toBe("PUT");
		expect(authHeader(capturedRequest(captured, 0))).toStartWith("Bearer ");
		expect(captured[0]?.init.body).toBe(JSON.stringify({ state: "idle" }));
		expect(captured[1]?.init.method).toBe("DELETE");
		expect(authHeader(capturedRequest(captured, 1))).toStartWith("Bearer ");
	});

	test("streams typed presence SSE events with normal auth", async () => {
		await useAgentAuthConnection(["presence:read"]);
		const captured = stubFetch(
			() =>
				new Response(
					[
						"event: presence-initial",
						'data: {"available":true,"asOf":"now","snapshots":[]}',
						"",
						"event: presence",
						'data: {"available":true,"asOf":"later","snapshots":[{"agentId":"agent-1","status":"online","state":"active"}]}',
						"",
						"event: presence-revoked",
						'data: {"agentIds":["agent-1","agent-2"]}',
						"",
					].join("\n"),
					{ headers: { "content-type": "text/event-stream" } },
				),
		);

		const client = createApiClient("http://server.test", { auth: "agent" });
		const events = [];
		for await (const event of client.subscribePresence({ agentIds: ["agent-1", "agent-2"] })) events.push(event);

		expect(events.map((event) => event.event)).toEqual(["presence-initial", "presence", "presence-revoked"]);
		expect(events.at(-1)).toEqual({
			event: "presence-revoked",
			data: { agentIds: ["agent-1", "agent-2"] },
		});
		expect(captured[0]?.url).toBe("http://server.test/api/presence/events?agentIds=agent-1%2Cagent-2");
		expect(authHeader(capturedRequest(captured, 0))).toStartWith("Bearer ");
		expect((captured[0]?.init.headers as Record<string, string>).Accept).toBe("text/event-stream");
	});
});

describe("agent session identity", () => {
	function connection(authAgentId: string): AgentAuthConnection {
		return {
			version: 1,
			baseUrl: "http://server.test",
			issuer: "http://server.test",
			authAgentId,
			authHostId: "host-1",
			name: `Agent ${authAgentId}`,
			agentPrivateJwk: { kty: "OKP" },
			agentPublicJwk: { kty: "OKP" },
			agentKid: `kid-${authAgentId}`,
			hostKid: "kid-host-1",
			grantedCapabilities: [],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
	}

	test("prefers the explicit override, then the innermost harness session key", () => {
		expect(resolveRuntimeSessionKey()).toBeNull();
		process.env.CLAUDE_CODE_SESSION_ID = "claude-1";
		expect(resolveRuntimeSessionKey()).toBe("claude-1");
		process.env.CODEX_THREAD_ID = "codex-1";
		expect(resolveRuntimeSessionKey()).toBe("codex-1");
		process.env.YELLO_AGENT_SESSION = "override-1";
		expect(resolveRuntimeSessionKey()).toBe("override-1");
	});

	test("each harness session resolves only its own claimed connection", () => {
		useTempConfigDir();

		process.env.YELLO_AGENT_SESSION = "session-a";
		saveAgentConnection(connection("agent-a"));
		expect(loadAgentConnection()?.authAgentId).toBe("agent-a");

		// A concurrent session never inherits another session's identity, even
		// though a connection exists on disk.
		process.env.YELLO_AGENT_SESSION = "session-b";
		expect(loadAgentConnection()).toBeNull();
		saveAgentConnection(connection("agent-b"));
		expect(loadAgentConnection()?.authAgentId).toBe("agent-b");

		process.env.YELLO_AGENT_SESSION = "session-a";
		expect(loadAgentConnection()?.authAgentId).toBe("agent-a");

		// Outside any harness session, the legacy first-connection behavior holds.
		delete process.env.YELLO_AGENT_SESSION;
		expect(loadAgentConnection()?.authAgentId).toBe("agent-a");
	});

	test("clearing a connection drops every session claim on it", () => {
		useTempConfigDir();

		process.env.YELLO_AGENT_SESSION = "session-a";
		saveAgentConnection(connection("agent-a"));
		clearAgentConnection("agent-a");

		expect(loadAgentConnection()).toBeNull();
		delete process.env.YELLO_AGENT_SESSION;
		expect(loadAgentConnection()).toBeNull();
	});
});
