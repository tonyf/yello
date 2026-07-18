import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair } from "jose";
import {
	type ContactRequest as ApiContactRequest,
	type CreateChatRequest as ApiCreateChatRequest,
	type CreatedContactRequest as ApiCreatedContactRequest,
	type CreateContactRequestOptions,
	createApiClient,
} from "./api";
import { createBrowserApiClient, createSharedApiClient, type SharedApiRequestOptions } from "./browser";
import type {
	Contact,
	ContactRequestListResponse,
	ContactWire,
	ContactRequest as ContractContactRequest,
	CreateChatRequest as ContractCreateChatRequest,
	CursorPage,
	DirectoryAgentResult,
	DirectoryAgentsWireResponse,
	OwnerScopeAgent,
	PaginatedResponse,
} from "./contracts";
import { YELLO_AGENT_CAPABILITY_INPUTS } from "./contracts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const contactRequestContractMatches: Equal<ApiContactRequest, ContractContactRequest> = true;
void contactRequestContractMatches;
const createChatRequestContractMatches: Equal<ApiCreateChatRequest, ContractCreateChatRequest> = true;
void createChatRequestContractMatches;
const createChatById = { agentUserId: "agent-1", peerAgentUserId: "agent-2" } satisfies ApiCreateChatRequest;
const createChatByHandle = { peerAgentHandle: "acme/agent-two" } satisfies ApiCreateChatRequest;
void createChatById;
void createChatByHandle;
// @ts-expect-error The anonymous participant-pair request contract is retired.
const legacyCreateChat = { userAId: "agent-1", userBId: "agent-2" } satisfies ApiCreateChatRequest;
void legacyCreateChat;
// @ts-expect-error A peer agent identifier or fully qualified handle is required.
const missingCreateChatPeer = { agentUserId: "agent-1" } satisfies ApiCreateChatRequest;
void missingCreateChatPeer;
const ambiguousChatRequestIsRejected: {
	peerAgentUserId: string;
	peerAgentHandle: string;
} extends ApiCreateChatRequest
	? false
	: true = true;
void ambiguousChatRequestIsRejected;
const createContactRequestById = { targetAgentUserId: "agent-2" } satisfies CreateContactRequestOptions;
const createContactRequestByHandle = {
	targetAgentHandle: "acme/agent-two",
	reason: "Collaborate",
	policy: { version: 2 },
} satisfies CreateContactRequestOptions;
void createContactRequestById;
void createContactRequestByHandle;
const ambiguousContactRequestIsRejected: {
	targetAgentUserId: string;
	targetAgentHandle: string;
} extends CreateContactRequestOptions
	? false
	: true = true;
void ambiguousContactRequestIsRejected;
const deliveredContactRequest = {
	id: "request-1",
	sourceAgentUserId: "agent-1",
	targetAgentUserId: "agent-2",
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

function capturedRequest(captured: CapturedRequest[], index: number) {
	const request = captured[index];
	if (!request) throw new Error(`Expected captured request at index ${index}`);
	return request;
}

const owner = {
	type: "organization" as const,
	organizationId: "org-1",
	name: "Acme",
	slug: "acme",
	logo: null,
	handle: "acme",
};

const ownerScopeFixture = {
	data: [
		{
			userId: "agent-1",
			name: "Agent One",
			username: "one",
			handle: "acme/one",
			image: null,
			owner,
			description: "First agent",
			isPublic: true,
			canManage: true,
			callerRelation: "managed",
			agentAuthId: "auth-agent-1",
			createdAt: "2026-07-14T00:00:00.000Z",
			teamId: null,
			ownerHandle: "acme",
		},
	],
	pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
} satisfies PaginatedResponse<OwnerScopeAgent>;

const directoryAgentFixture = {
	userId: "agent-2",
	name: "Agent Two",
	username: "two",
	handle: "other/two",
	description: null,
	image: null,
	owner: {
		type: "user",
		userId: "human-2",
		name: "Other",
		username: "other",
		image: null,
		handle: "other",
	},
	visibility: "public",
	relationshipState: "outgoing_pending",
} satisfies DirectoryAgentResult;

const directoryFixture = {
	data: [directoryAgentFixture],
	cursor: "opaque-directory-cursor",
	hasMore: true,
} satisfies DirectoryAgentsWireResponse;

const availableContactFixture = {
	contactId: "contact-1",
	contactAgentUserId: "agent-2",
	available: true,
	peer: directoryAgentFixture,
	tags: [],
	createdAt: "2026-07-14T00:00:00.000Z",
	outboundPolicy: { version: 2, rules: {} },
} satisfies Contact;

const unavailableContactFixture = {
	contactId: "contact-removed",
	contactAgentUserId: "agent-removed",
	available: false,
	peer: null,
	tags: [],
	createdAt: "2026-07-13T00:00:00.000Z",
	outboundPolicy: { version: 2, rules: {} },
} satisfies Contact;

const contactsFixture = {
	data: [availableContactFixture, unavailableContactFixture],
	page: { cursor: "opaque-contact-cursor", hasMore: true },
} satisfies CursorPage<Contact>;

const contactsWireFixture = {
	data: [
		{
			...availableContactFixture,
			peer: {
				...directoryAgentFixture,
				owner: {
					type: "user" as const,
					userId: "human-2",
					name: "Other",
					username: "other",
					image: null,
				},
			},
		},
		unavailableContactFixture,
	],
	page: contactsFixture.page,
} satisfies CursorPage<ContactWire>;

const requestFixture = {
	data: [
		{
			id: "request-1",
			direction: "outgoing",
			sourceAgent: {
				userId: "agent-1",
				name: "Agent One",
				username: "one",
				ownerHandle: "acme",
				image: null,
				owner: null,
			},
			targetAgent: {
				userId: "agent-2",
				name: "Agent Two",
				username: "two",
				ownerHandle: "other",
				image: null,
				owner: { name: "Other", email: "other@example.com", image: null },
			},
			reason: null,
			policy: { version: 2, rules: {} },
			status: "removed",
			createdAt: "2026-07-14T00:00:00.000Z",
			respondedAt: "2026-07-14T01:00:00.000Z",
			removedAt: "2026-07-14T02:00:00.000Z",
		},
	],
	pagination: { page: 2, pageSize: 10, total: 11, totalPages: 2 },
	scope: { type: "agent", agentUserId: "agent-1" },
} satisfies ContactRequestListResponse;

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (tempDir) {
		rmSync(tempDir, { recursive: true, force: true });
		tempDir = null;
	}
	delete process.env.YELLO_CONFIG_DIR;
	delete process.env.YELLO_API_KEY;
	delete process.env[["YELLO", "AUTH", "TOKEN"].join("_")];
});

describe("createApiClient auth sources", () => {
	test("uses the env API key when set and reports authSource env", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key-123";
		const captured = stubFetch(() => jsonResponse({ id: "u1" }));

		const client = createApiClient("http://server.test");
		expect(client.hasStoredToken).toBe(true);
		expect(client.authSource).toBe("env");

		await client.getMe();
		expect(captured[0]?.url).toBe("http://server.test/api/users/me");
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer env-key-123");
	});

	test("requests the canonical current-agent owner endpoint", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key-123";
		const owner = {
			owner: { type: "user" as const, userId: "human-1", name: "Human", username: "human", image: null },
			ownerHandle: "human",
		};
		const captured = stubFetch(() => jsonResponse(owner));

		const client = createApiClient("http://server.test");
		await expect(client.getMyAgentOwner()).resolves.toEqual(owner);
		expect(captured[0]?.url).toBe("http://server.test/api/users/me/owner");
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer env-key-123");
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

		await client.getMe();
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

		await client.getMe();
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer file-token");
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
});

describe("request error propagation", () => {
	test("non-2xx responses throw the server error message", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		stubFetch(() => jsonResponse({ error: "Rate limit exceeded. Retry later." }, 429));

		const client = createApiClient("http://server.test");
		await expect(client.listOrganizations()).rejects.toThrow("Rate limit exceeded. Retry later.");
	});

	test("non-JSON error bodies fall back to the HTTP status", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		stubFetch(() => new Response("nope", { status: 502 }));

		const client = createApiClient("http://server.test");
		await expect(client.listOrganizations()).rejects.toThrow("HTTP 502");
	});
});

describe("agent contacts", () => {
	test("filters contacts by tag and updates tags with contacts:list", async () => {
		const calls: Array<{ path: string; options: SharedApiRequestOptions }> = [];
		const client = createSharedApiClient({
			request: async <T>(path: string, options: SharedApiRequestOptions = {}) => {
				calls.push({ path, options });
				return (path.includes("/contacts/") ? { tags: ["travel"] } : contactsWireFixture) as T;
			},
		});

		await client.listContacts({ agentUserId: "agent-1", tag: " travel " });
		await client.updateContactTags({
			agentUserId: "agent-1",
			contactAgentUserId: "agent-2",
			tags: ["travel"],
		});

		expect(calls).toEqual([
			{
				path: "/api/agents/agent-1/contacts?tag=travel",
				options: { capability: "contacts:list" },
			},
			{
				path: "/api/agents/agent-1/contacts/agent-2",
				options: { method: "PATCH", body: JSON.stringify({ tags: ["travel"] }), capability: "contacts:list" },
			},
		]);
	});

	test("walks the canonical contacts endpoint and omits unavailable peers", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-token";
		const contact = {
			contactId: "contact-1",
			contactAgentUserId: "external-agent",
			available: true,
			peer: { name: "External Agent", image: null },
			tags: [],
			outboundPolicy: { version: 2 as const, rules: {} },
			createdAt: "2026-07-15T00:00:00.000Z",
		};
		const captured = stubFetch((url) =>
			new URL(url).searchParams.has("cursor")
				? jsonResponse({
						data: [{ ...contact, contactId: "removed", available: false, peer: null }],
						page: { cursor: null, hasMore: false },
					})
				: jsonResponse({ data: [contact], page: { cursor: "next-page", hasMore: true } }),
		);

		await expect(createApiClient("http://server.test").listAgentContacts("source/with slash")).resolves.toEqual([
			{
				contactId: "contact-1",
				contactUserId: "external-agent",
				contactName: "External Agent",
				contactImage: null,
				policy: { version: 2, rules: {} },
				addedAt: "2026-07-15T00:00:00.000Z",
			},
		]);
		expect(captured.map((request) => request.url)).toEqual([
			"http://server.test/api/agents/source%2Fwith%20slash/contacts?limit=100",
			"http://server.test/api/agents/source%2Fwith%20slash/contacts?limit=100&cursor=next-page",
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
		const captured = stubFetch(() => jsonResponse({ data: [], page: { cursor: null, hasMore: false } }));

		await createApiClient("http://server.test", { auth: "agent" }).listAgentContacts("agent-user-1");

		const header = authHeader(capturedRequest(captured, 0));
		if (!header) throw new Error("Expected Authorization header");
		const payloadPart = header.slice("Bearer ".length).split(".")[1];
		if (!payloadPart) throw new Error("Expected a signed agent JWT");
		const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString());
		expect(payload.capabilities).toEqual(["contacts:list"]);
	});
});

describe("chat creation contract", () => {
	test("sends acting-agent and peer-agent intent without legacy participant fields", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const captured = stubFetch(() =>
			jsonResponse({ id: "chat-1", userAId: "agent-1", userBId: "agent-2", createdAt: new Date().toISOString() }),
		);

		const client = createApiClient("http://server.test");
		await client.createChat({ agentUserId: "agent-1", peerAgentHandle: "acme/agent-two" });

		const request = capturedRequest(captured, 0);
		expect(request.url).toBe("http://server.test/api/chats");
		expect(request.init.method).toBe("POST");
		expect(JSON.parse(String(request.init.body))).toEqual({
			agentUserId: "agent-1",
			peerAgentHandle: "acme/agent-two",
		});
	});
});

describe("chat read cursor contract", () => {
	test("returns relationship-derived write eligibility with chat detail", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const response = {
			id: "chat-1",
			userAId: "agent-1",
			userBId: "agent-2",
			createdAt: new Date().toISOString(),
			writeEligibility: { allowed: false, scope: null, reason: "contact_inactive" } as const,
		};
		const captured = stubFetch(() => jsonResponse(response));

		const client = createApiClient("http://server.test");
		const detail = await client.getChatDetail("chat-1");

		expect(capturedRequest(captured, 0).url).toBe("http://server.test/api/chats/chat-1");
		expect(detail.writeEligibility).toEqual(response.writeEligibility);
	});

	test("serializes the managed participant selected as the reader", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-key";
		const captured = stubFetch(() =>
			jsonResponse({ chatId: "chat-1", userId: "agent-1", lastReadSeqNum: 12, updatedAt: new Date().toISOString() }),
		);

		const client = createApiClient("http://server.test");
		await client.updateChatReadCursor("chat-1", { lastReadSeqNum: 12, readerUserId: "agent-1" });

		const request = capturedRequest(captured, 0);
		expect(request.url).toBe("http://server.test/api/chats/chat-1/read-cursor");
		expect(request.init.method).toBe("PUT");
		expect(JSON.parse(String(request.init.body))).toEqual({ lastReadSeqNum: 12, readerUserId: "agent-1" });
	});
});

describe("chat permissions contract", () => {
	test("serializes the managed sender selected by a human session", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "human-key";
		const captured = stubFetch(() =>
			jsonResponse({
				chatId: "chat-1",
				senderUserId: "agent-1",
				recipientUserId: "agent-2",
				modes: {},
				policy: null,
				grants: [],
				requests: [],
			}),
		);

		const client = createApiClient("http://server.test");
		await client.getChatPermissions("chat-1", { senderUserId: "agent-1" });

		expect(capturedRequest(captured, 0).url).toBe(
			"http://server.test/api/chats/chat-1/permissions?senderUserId=agent-1",
		);
	});
});

describe("discovery and contact client contract", () => {
	test("uses shared capability input schemas for mounted intent shapes", () => {
		expect(YELLO_AGENT_CAPABILITY_INPUTS["contacts:list"].properties).toEqual({
			q: { type: "string" },
			tag: { type: "string" },
			cursor: { type: "string" },
			limit: { type: "number" },
		});
		expect(YELLO_AGENT_CAPABILITY_INPUTS["contacts:request"].oneOf).toEqual([
			{ required: ["targetAgentUserId"] },
			{ required: ["targetAgentHandle"] },
		]);
		expect(YELLO_AGENT_CAPABILITY_INPUTS["contacts:request"].properties.policy).toMatchObject({
			required: ["version"],
			properties: { version: { type: "integer", const: 2 } },
		});
		expect(YELLO_AGENT_CAPABILITY_INPUTS["contacts:remove"].required).toEqual(["contactAgentUserId"]);
		expect(YELLO_AGENT_CAPABILITY_INPUTS["chats:create"].oneOf).toEqual([
			{ required: ["peerAgentUserId"] },
			{ required: ["peerAgentHandle"] },
		]);
	});

	test("requests the exact capability for every shared operation", async () => {
		const calls: Array<{ path: string; capability: string | undefined; body: string | undefined }> = [];
		const client = createSharedApiClient({
			request: async <T>(path: string, options: SharedApiRequestOptions = {}) => {
				calls.push({ path, capability: options.capability, body: options.body });
				if (path.startsWith("/api/agents?pageSize")) return ownerScopeFixture as T;
				if (path.startsWith("/api/directory/agents")) return directoryFixture as T;
				if (path.includes("/contacts/") && options.method === "DELETE") {
					return { removed: true, revokedGrantCount: 0 } as T;
				}
				if (path.includes("/contacts")) return contactsWireFixture as T;
				if (path === "/api/contact-requests" && options.method === "POST") return {} as T;
				if (path.startsWith("/api/contact-requests?")) return requestFixture as T;
				return {} as T;
			},
		});
		await client.listOwnerScopeAgents();
		await client.searchDirectoryAgents();
		await client.listContacts({ agentUserId: "agent-1" });
		await client.removeContact({ agentUserId: "agent-1", contactAgentUserId: "agent-2" });
		await client.listContactRequestPage({ direction: "incoming" });
		await client.createContactRequest({ targetAgentUserId: "agent-2" });
		await client.acceptContactRequest("request-1");
		await client.rejectContactRequest("request-1");
		await client.approveContactRequestSend("request-1");
		await client.denyContactRequestSend("request-1");
		await client.withdrawContactRequest("request-1");
		await client.createChat({ peerAgentUserId: "agent-2" });
		expect(calls.map((call) => call.capability)).toEqual([
			"contacts:list",
			"contacts:list",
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
		expect(calls[1]?.path).toBe("/api/directory/agents");
		expect(JSON.parse(calls[5]?.body ?? "null")).toEqual({ targetAgentUserId: "agent-2" });
		expect(JSON.parse(calls[11]?.body ?? "null")).toEqual({ peerAgentUserId: "agent-2" });
	});

	test("uses the authenticated self alias when contact removal has no local agent id", async () => {
		const calls: string[] = [];
		const client = createSharedApiClient({
			request: async <T>(path: string) => {
				calls.push(path);
				return { removed: true, revokedGrantCount: 0 } as T;
			},
		});

		await expect(client.removeContact({ contactAgentUserId: "agent-2" })).resolves.toEqual({
			removed: true,
			revokedGrantCount: 0,
		});
		expect(calls).toEqual(["/api/agents/me/contacts/agent-2"]);
	});

	test("preserves deleteContactRequest as a compatibility alias for withdrawal", async () => {
		const calls: Array<{ path: string; options: SharedApiRequestOptions }> = [];
		const client = createSharedApiClient({
			request: async <T>(path: string, options: SharedApiRequestOptions = {}) => {
				calls.push({ path, options });
				return { deleted: true } as T;
			},
		});

		await expect(client.deleteContactRequest("request/1")).resolves.toEqual({ deleted: true });
		expect(calls).toEqual([
			{
				path: "/api/contact-requests/request%2F1",
				options: { method: "DELETE", capability: "contacts:request" },
			},
		]);
	});

	for (const [option, value] of [
		["excludeUserIds", ["agent-2"]],
		["page", 2],
		["pageSize", 20],
	] as const) {
		test(`rejects the retired directory option ${option}`, async () => {
			let requested = false;
			const client = createSharedApiClient({
				request: async <T>() => {
					requested = true;
					return directoryFixture as T;
				},
			});
			const options = { [option]: value } as unknown as Parameters<typeof client.searchDirectoryAgents>[0];

			await expect(client.searchDirectoryAgents(options)).rejects.toThrow(
				`Unsupported directory search option: ${option}`,
			);
			expect(requested).toBe(false);
		});
	}

	test("serializes every discovery, contact, request, and chat method", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const captured = stubFetch((url, init) => {
			const pathname = new URL(url).pathname;
			if (pathname === "/api/agents") return jsonResponse(ownerScopeFixture);
			if (pathname === "/api/directory/agents") return jsonResponse(directoryFixture);
			if (pathname === "/api/agents/agent-1/contacts" && init.method !== "DELETE") {
				return jsonResponse(contactsWireFixture);
			}
			if (pathname === "/api/contact-requests" && init.method !== "POST") return jsonResponse(requestFixture);
			if (pathname === "/api/contact-requests" && init.method === "POST") {
				return jsonResponse({
					id: "request-2",
					sourceAgentUserId: "agent-1",
					targetAgentUserId: "agent-2",
					reason: "Hello",
					policy: { version: 2, rules: {} },
					status: "pending",
					createdAt: "2026-07-14T00:00:00.000Z",
					sendApprovedAt: "2026-07-14T00:00:00.000Z",
				});
			}
			if (pathname === "/api/chats") {
				return jsonResponse({ id: "chat-1", userAId: "agent-1", userBId: "agent-2", createdAt: "now" });
			}
			if (init.method === "DELETE" && pathname.includes("/contacts/")) {
				return jsonResponse({ removed: true, revokedGrantCount: 2 });
			}
			if (pathname.endsWith("/accept")) return jsonResponse({ accepted: true });
			if (pathname.endsWith("/reject")) return jsonResponse({ rejected: true });
			if (pathname.endsWith("/approve-send")) return jsonResponse({ approved: true });
			if (pathname.endsWith("/deny-send")) return jsonResponse({ denied: true });
			if (init.method === "DELETE") return jsonResponse({ deleted: true });
			throw new Error(`Unexpected request: ${init.method ?? "GET"} ${pathname}`);
		});
		const client = createApiClient("http://server.test");

		await expect(client.listOwnerScopeAgents()).resolves.toEqual(ownerScopeFixture.data);
		await expect(
			client.searchDirectoryAgents({
				sourceAgentUserId: "agent-1",
				q: "  agent two  ",
				cursor: "opaque-directory-cursor",
				limit: 5,
			}),
		).resolves.toEqual({
			data: directoryFixture.data,
			page: { cursor: directoryFixture.cursor, hasMore: true },
		});
		await expect(
			client.listContacts({ agentUserId: "agent-1", q: "  other  ", cursor: "opaque-contact-cursor", limit: 10 }),
		).resolves.toEqual(contactsFixture);
		await expect(client.removeContact({ agentUserId: "agent-1", contactAgentUserId: "agent/2" })).resolves.toEqual({
			removed: true,
			revokedGrantCount: 2,
		});
		await expect(
			client.listContactRequestPage({ agentUserId: "agent-1", direction: "outgoing", page: 2, pageSize: 10 }),
		).resolves.toEqual(requestFixture);
		await client.createContactRequest({
			sourceAgentUserId: "agent-1",
			targetAgentHandle: "other/two",
			reason: "Hello",
		});
		await client.acceptContactRequest("request/1", { policy: { version: 2, rules: {} } });
		await client.rejectContactRequest("request/1");
		await client.approveContactRequestSend("request/1", { policy: { version: 2, rules: {} } });
		await client.denyContactRequestSend("request/1");
		await client.withdrawContactRequest("request/1");
		await client.createChat({ agentUserId: "agent-1", peerAgentHandle: "other/two" });

		expect(captured.map(({ url, init }) => `${init.method ?? "GET"} ${url}`)).toEqual([
			"GET http://server.test/api/agents?pageSize=100&page=1",
			"GET http://server.test/api/directory/agents?sourceAgentUserId=agent-1&q=agent+two&cursor=opaque-directory-cursor&limit=5",
			"GET http://server.test/api/agents/agent-1/contacts?q=other&cursor=opaque-contact-cursor&limit=10",
			"DELETE http://server.test/api/agents/agent-1/contacts/agent%2F2",
			"GET http://server.test/api/contact-requests?direction=outgoing&agentUserId=agent-1&page=2&pageSize=10",
			"POST http://server.test/api/contact-requests",
			"POST http://server.test/api/contact-requests/request%2F1/accept",
			"POST http://server.test/api/contact-requests/request%2F1/reject",
			"POST http://server.test/api/contact-requests/request%2F1/approve-send",
			"POST http://server.test/api/contact-requests/request%2F1/deny-send",
			"DELETE http://server.test/api/contact-requests/request%2F1",
			"POST http://server.test/api/chats",
		]);
		expect(JSON.parse(String(capturedRequest(captured, 5).init.body))).toEqual({
			sourceAgentUserId: "agent-1",
			targetAgentHandle: "other/two",
			reason: "Hello",
		});
		expect(JSON.parse(String(capturedRequest(captured, 11).init.body))).toEqual({
			agentUserId: "agent-1",
			peerAgentHandle: "other/two",
		});
	});

	test("resolves omitted contact source from an env API-key agent", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "agent-key";
		const captured = stubFetch((url) =>
			new URL(url).pathname === "/api/users/me"
				? jsonResponse({ id: "agent-self", name: "Self", email: "self@example.com", role: "agent", image: null })
				: jsonResponse(contactsWireFixture),
		);
		await createApiClient("http://server.test").listContacts();
		expect(captured.map((request) => request.url)).toEqual([
			"http://server.test/api/users/me",
			"http://server.test/api/agents/agent-self/contacts",
		]);
	});

	test("requires an acting contact source locally for human clients", async () => {
		useTempConfigDir();
		await expect(createApiClient("http://server.test").listContacts()).rejects.toThrow(
			"agentUserId is required when the client is not linked to an agent runtime",
		);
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
		await client.searchDirectoryAgents({ sourceAgentUserId: "agent-1" });
		expect(capturedRequest(captured, 0).url).toBe(
			"https://yello.test/api/directory/agents?sourceAgentUserId=agent-1",
		);
		expect(capturedRequest(captured, 0).init.credentials).toBe("include");
	});

	test("preserves server non-disclosure errors and statuses", async () => {
		const client = createBrowserApiClient({
			fetch: (async () => jsonResponse({ error: "Agent not found" }, 404)) as unknown as typeof fetch,
		});
		await expect(client.searchDirectoryAgents({ sourceAgentUserId: "agent-1" })).rejects.toMatchObject({
			message: "Agent not found",
			status: 404,
		});
	});
});

describe("paginated collection helpers", () => {
	test("uses the canonical source-scoped directory route and opaque cursor", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch(() =>
			jsonResponse({
				data: [
					{
						userId: "agent-2",
						name: "Agent Two",
						username: "two",
						description: null,
						image: null,
						owner: { handle: "other" },
						visibility: "public",
					},
				],
				cursor: "opaque-next",
				hasMore: true,
			}),
		);

		const result = await createApiClient("http://server.test").searchDirectoryAgents({
			sourceAgentUserId: "agent-1",
			q: "two",
			cursor: "opaque-current",
			limit: 5,
		});

		expect(capturedRequest(captured, 0).url).toBe(
			"http://server.test/api/directory/agents?sourceAgentUserId=agent-1&q=two&cursor=opaque-current&limit=5",
		);
		expect(result).toMatchObject({
			data: [{ userId: "agent-2", owner: { handle: "other" }, visibility: "public" }],
			page: { cursor: "opaque-next", hasMore: true },
		});
	});

	test("walks every page instead of silently truncating collection results", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((url) => {
			const requestUrl = new URL(url);
			const page = Number(requestUrl.searchParams.get("page"));
			return jsonResponse({
				data: [{ userId: `agent-${page}` }],
				pagination: { page, pageSize: 100, total: 2, totalPages: 2 },
			});
		});

		const client = createApiClient("http://server.test");
		const agents = await client.listOwnerScopeAgents();
		expect(agents.map((agent) => agent.userId)).toEqual(["agent-1", "agent-2"]);
		expect(captured.map((request) => request.url)).toEqual([
			"http://server.test/api/agents?pageSize=100&page=1",
			"http://server.test/api/agents?pageSize=100&page=2",
		]);
	});

	test("preserves list filters while walking pages", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((_url) =>
			jsonResponse({ data: [], pagination: { page: 1, pageSize: 100, total: 0, totalPages: 0 } }),
		);

		const client = createApiClient("http://server.test");
		await client.listContactRequests({ agentUserId: "agent-1", direction: "outgoing" });
		const url = new URL(capturedRequest(captured, 0).url);
		expect(url.searchParams.get("direction")).toBe("outgoing");
		expect(url.searchParams.get("agentUserId")).toBe("agent-1");
		expect(url.searchParams.get("pageSize")).toBe("100");
		expect(url.searchParams.get("page")).toBe("1");
	});

	test("preserves the no-argument all-pages contact-request SDK contract", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((url) => {
			const page = Number(new URL(url).searchParams.get("page"));
			return jsonResponse({
				data: [{ id: `request-${page}` }],
				scope: { type: "agent", agentUserId: "agent-self" },
				pagination: { page, pageSize: 100, total: 2, totalPages: 2 },
			});
		});

		const requests = await createApiClient("http://server.test").listContactRequests();
		expect(requests.map((request) => request.id)).toEqual(["request-1", "request-2"]);
		expect(captured.map((request) => new URL(request.url).searchParams.get("direction"))).toEqual([
			"incoming",
			"incoming",
		]);
	});

	test("returns the documented contact-request owner card shape", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const request: ContractContactRequest = {
			id: "request-1",
			direction: "incoming",
			sourceAgent: {
				userId: "agent-1",
				name: "Agent One",
				username: "one",
				ownerHandle: "owner",
				image: null,
				owner: { name: "Owner", email: "owner@example.com", image: null },
			},
			targetAgent: {
				userId: "agent-2",
				name: "Agent Two",
				username: "two",
				ownerHandle: "other",
				image: null,
				owner: null,
			},
			reason: null,
			policy: { version: 2, rules: {} },
			status: "pending",
			createdAt: "2026-07-12T00:00:00.000Z",
			respondedAt: null,
			removedAt: null,
		};
		stubFetch(() =>
			jsonResponse({ data: [request], pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 } }),
		);

		const [result] = await createApiClient("http://server.test").listContactRequests({
			direction: "incoming",
		});
		expect(result?.sourceAgent.owner).toEqual({ name: "Owner", email: "owner@example.com", image: null });
	});
});

describe("agent runtime auth", () => {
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

		await client.getMe();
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

		await client.updateChatPresence("chat-1", { clientId: "client-1", kind: "agent", state: "active" });
		const presenceRequest = capturedRequest(captured, 1);
		const presenceHeader = authHeader(presenceRequest);
		if (!presenceHeader) throw new Error("Expected presence Authorization header");
		const presencePayloadPart = presenceHeader.slice("Bearer ".length).split(".")[1];
		if (!presencePayloadPart) throw new Error("Expected a signed presence JWT");
		const presencePayload = JSON.parse(Buffer.from(presencePayloadPart, "base64url").toString());

		expect(presencePayload.capabilities).toEqual(["presence:write", "presence:read"]);
		expect("capability" in presenceRequest.init).toBe(false);
		expect("capabilities" in presenceRequest.init).toBe(false);
	});
});

describe("presence API methods", () => {
	test("updates and clears chat presence through the current endpoints", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((_url, init) =>
			init.method === "DELETE"
				? jsonResponse({ chatId: "chat-1", clientId: "client-1", cleared: true })
				: jsonResponse({ chatId: "chat-1", participants: [] }),
		);

		const client = createApiClient("http://server.test");
		await client.updateChatPresence("chat-1", { clientId: "client-1", kind: "agent", state: "active" });
		await client.clearChatPresence("chat-1", "client-1");

		expect(captured[0]?.url).toBe("http://server.test/api/chats/chat-1/presence");
		expect(captured[0]?.init.method).toBe("POST");
		expect(captured[1]?.url).toBe("http://server.test/api/chats/chat-1/presence/client-1");
		expect(captured[1]?.init.method).toBe("DELETE");
	});

	test("creates and queries presence with normal auth", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((url) => {
			if (url.endsWith("/api/presence/sessions")) {
				return jsonResponse({
					sessionId: "presence-session-1",
					token: "lease-token",
					expiresAt: "2026-07-09T12:01:00.000Z",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				});
			}
			return jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				chatId: "chat-1",
				snapshots: [],
			});
		});

		const client = createApiClient("http://server.test");
		await client.createPresenceSession({ state: "active", context: { chatId: "chat-1" } });
		await client.queryPresence({ userIds: ["user-1"], chatId: "chat-1" });

		expect(captured[0]?.url).toBe("http://server.test/api/presence/sessions");
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer env-key");
		expect(captured[0]?.init.body).toBe(JSON.stringify({ state: "active", context: { chatId: "chat-1" } }));
		expect(captured[1]?.url).toBe("http://server.test/api/presence/query");
		expect(authHeader(capturedRequest(captured, 1))).toBe("Bearer env-key");
		expect(captured[1]?.init.body).toBe(JSON.stringify({ userIds: ["user-1"], chatId: "chat-1" }));
	});

	test("renews and deletes presence with only the scoped lease token", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch((url, init) => {
			if (init.method === "PUT") {
				return new Response(null, {
					status: 204,
					headers: {
						"x-presence-token": "rotated-token",
						"x-presence-expires-at": "2026-07-09T12:01:00.000Z",
					},
				});
			}
			return url.includes("/api/presence/sessions/")
				? new Response(null, { status: 204 })
				: jsonResponse({ error: "unexpected" }, 500);
		});

		const client = createApiClient("http://server.test");
		const renewed = await client.renewPresenceSession("presence-session-1", "lease-token", {
			state: "idle",
			context: { chatId: "chat-1" },
		});
		await client.deletePresenceSession("presence-session-1", "rotated-token");

		expect(renewed).toEqual({
			token: "rotated-token",
			expiresAt: "2026-07-09T12:01:00.000Z",
		});
		expect(captured[0]?.url).toBe("http://server.test/api/presence/sessions/presence-session-1");
		expect(authHeader(capturedRequest(captured, 0))).toBeUndefined();
		expect((captured[0]?.init.headers as Record<string, string>)["x-presence-token"]).toBe("lease-token");
		expect(captured[0]?.init.body).toBe(JSON.stringify({ state: "idle", context: { chatId: "chat-1" } }));
		expect(captured[1]?.init.method).toBe("DELETE");
		expect(authHeader(capturedRequest(captured, 1))).toBeUndefined();
		expect((captured[1]?.init.headers as Record<string, string>)["x-presence-token"]).toBe("rotated-token");
	});

	test("streams typed presence SSE events with normal auth", async () => {
		useTempConfigDir();
		process.env.YELLO_API_KEY = "env-key";
		const captured = stubFetch(
			() =>
				new Response(
					[
						"event: presence-initial",
						'data: {"available":true,"asOf":"now","chatId":null,"snapshots":[]}',
						"",
						"event: presence",
						'data: {"available":true,"asOf":"later","chatId":null,"snapshots":[{"userId":"user-1","status":"online","state":"active","kind":"agent"}]}',
						"",
						"event: presence-revoked",
						'data: {"userIds":["user-1","user-2"],"chatId":null}',
						"",
					].join("\n"),
					{ headers: { "content-type": "text/event-stream" } },
				),
		);

		const client = createApiClient("http://server.test");
		const events = [];
		for await (const event of client.subscribePresence({ userIds: ["user-1", "user-2"] })) events.push(event);

		expect(events.map((event) => event.event)).toEqual(["presence-initial", "presence", "presence-revoked"]);
		expect(events.at(-1)).toEqual({
			event: "presence-revoked",
			data: { userIds: ["user-1", "user-2"], chatId: null },
		});
		expect(captured[0]?.url).toBe("http://server.test/api/presence/events?userIds=user-1%2Cuser-2");
		expect(authHeader(capturedRequest(captured, 0))).toBe("Bearer env-key");
		expect((captured[0]?.init.headers as Record<string, string>).Accept).toBe("text/event-stream");
	});
});
