import type { ApiType } from "@yellobook/server";
import type { hc, InferResponseType } from "hono/client";
import type {
	AcceptContactRequestResult,
	ApproveContactRequestSendResult,
	Chat,
	Contact,
	ContactRequest,
	ContactRequestDirection,
	ContactRequestListResponse,
	ContactRequestPolicyUpdate,
	ContactWire,
	CreateChatRequest,
	CreateContactRequest,
	CreatedContactRequest,
	CursorPage,
	DenyContactRequestSendResult,
	DirectoryAgentResult,
	ListContactRequestsOptions,
	ListContactsOptions,
	ListDirectoryAgentsOptions,
	OwnerScopeAgent,
	RejectContactRequestResult,
	RemoveContactOptions,
	RemoveContactResult,
	UpdateContactTagsOptions,
	UpdateContactTagsResult,
	WithdrawContactRequestResult,
	YelloAgentCapability,
} from "./contracts";
import { type ChatMessage, type ChatStreamEvent, parseChatStreamBlock } from "./s2-chat";

export type SharedApiRequestOptions = {
	method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	body?: string;
	capability?: YelloAgentCapability;
	capabilities?: readonly YelloAgentCapability[];
	signal?: AbortSignal;
	/** Reports the HTTP status of a successful response (e.g. find-or-create 200 vs 201). */
	observeStatus?: (status: number) => void;
};

export type SharedApiTransport = <T>(path: string, options?: SharedApiRequestOptions) => Promise<T>;
export type SharedApiRawTransport = (path: string, options?: SharedApiRequestOptions) => Promise<Response>;

export type ChatStreamPosition = { seqNum: number; timestamp: string };
export type SendChatMessageResult = {
	message: ChatMessage;
	append: { start: ChatStreamPosition; end: ChatStreamPosition; tail: ChatStreamPosition };
};
export type ChatCursorResult = {
	cursor: { id: string; chatId: string; agentId: string; lastReadSeqNum: number; updatedAt: string };
	tail: ChatStreamPosition;
};

export type SharedApiClientOptions = {
	request: SharedApiTransport;
	rawRequest?: SharedApiRawTransport;
	/** Returns the linked durable Yello agent identity ID for an Agent Auth runtime client. */
	resolveRuntimeAgentId?: () => string | null | Promise<string | null>;
};

type TypedApiClient = ReturnType<typeof hc<ApiType>>;
type AgentsResponse = { data: OwnerScopeAgent[]; pagination: { totalPages: number } };
type DirectoryAgentsResponse = InferResponseType<TypedApiClient["directory"]["agents"]["$get"], 200>;
type ContactsResponse = InferResponseType<TypedApiClient["contacts"]["$get"], 200>;
type ContactRequestListResponseFromApi = InferResponseType<TypedApiClient["contact-requests"]["$get"], 200>;
type CreatedContactRequestFromApi = InferResponseType<TypedApiClient["contact-requests"]["$post"], 201>;
type CreatedChatFromApi = InferResponseType<TypedApiClient["chats"]["$post"], 201>;
type UpdateContactTagsFromApi = InferResponseType<TypedApiClient["contacts"][":contactAgentId"]["$patch"], 200>;
type RemoveContactFromApi = InferResponseType<TypedApiClient["contacts"][":contactAgentId"]["$delete"], 200>;
type WithdrawContactRequestFromApi = InferResponseType<TypedApiClient["contact-requests"][":id"]["$delete"], 200>;

function addOptionalQuery(params: URLSearchParams, key: string, value: string | number | undefined) {
	if (value !== undefined && value !== "") params.set(key, String(value));
}

const RETIRED_DIRECTORY_OPTIONS = ["excludeUserIds", "page", "pageSize"] as const;

function rejectRetiredDirectoryOptions(options: ListDirectoryAgentsOptions): void {
	const retiredOptions = RETIRED_DIRECTORY_OPTIONS.filter((key) => Object.hasOwn(options, key));
	if (retiredOptions.length === 0) return;
	throw new Error(
		`Unsupported directory search option${retiredOptions.length === 1 ? "" : "s"}: ${retiredOptions.join(", ")}`,
	);
}

async function actingAgentId(options: { agentId?: string }, client: SharedApiClientOptions) {
	if (options.agentId) return options.agentId;
	const runtimeAgentId = await client.resolveRuntimeAgentId?.();
	if (runtimeAgentId) return undefined;
	throw new Error("agentId is required when the client is not linked to an agent runtime");
}

/**
 * Build the shared discovery/contact/chat API over an injected JSON transport.
 * This module is dependency-free and safe for browser, CLI, TUI, and server-side consumers.
 */
export function createSharedApiClient(client: SharedApiClientOptions) {
	const { request } = client;
	const requireRawRequest = () => {
		if (!client.rawRequest) throw new Error("This client does not support streaming responses");
		return client.rawRequest;
	};
	async function withdrawContactRequest(requestId: string): Promise<WithdrawContactRequestResult> {
		return request<WithdrawContactRequestFromApi>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
			method: "DELETE",
			capability: "contacts:request",
		});
	}

	async function requestContactRequestPage(
		options: ListContactRequestsOptions & { direction: ContactRequestDirection },
	): Promise<ContactRequestListResponse> {
		const params = new URLSearchParams({ direction: options.direction });
		addOptionalQuery(params, "agentId", options.agentId);
		addOptionalQuery(params, "page", options.page ?? 1);
		addOptionalQuery(params, "pageSize", options.pageSize ?? 100);
		const response = await request<ContactRequestListResponseFromApi>(`/api/contact-requests?${params.toString()}`, {
			capability: "contacts:list",
		});
		// TODO(YELLO-130): reconcile the legacy status union with InferResponseType.
		return response as unknown as ContactRequestListResponse;
	}

	return {
		async listChats(): Promise<Chat[]> {
			const chats: Chat[] = [];
			for (let page = 1; ; page += 1) {
				const response = await request<{
					data: Chat[];
					pagination: { page: number; pageSize: number; hasMore: boolean };
				}>(`/api/chats?pageSize=100&page=${page}`, { capability: "chats:list" });
				if (!Array.isArray(response.data) || typeof response.pagination?.hasMore !== "boolean") {
					throw new Error("Invalid paginated response from /api/chats");
				}
				chats.push(...response.data);
				if (!response.pagination.hasMore) return chats;
			}
		},

		/** Human sessions only. Agent clients use listChats and compose participant metadata locally. */
		getChat(chatId: string): Promise<Chat> {
			return request<Chat>(`/api/chats/${encodeURIComponent(chatId)}`);
		},

		/** Agent credentials only; the authenticated agent is always the sender. */
		sendChatMessage(chatId: string, body: { content: string }): Promise<SendChatMessageResult> {
			return request<SendChatMessageResult>(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
				method: "POST",
				body: JSON.stringify(body),
			});
		},

		/** Agent credentials only. A missing cursor is represented as null. */
		async getChatCursor(chatId: string): Promise<ChatCursorResult | null> {
			try {
				return await request<ChatCursorResult>(`/api/chats/${encodeURIComponent(chatId)}/cursor`);
			} catch (error) {
				if (error instanceof ApiError && error.status === 404) return null;
				throw error;
			}
		},

		/** Human owners and participant agents may read. Only the server persists agent cursor progress. */
		async *readChatMessages(
			chatId: string,
			options: { startIdx: number; endIdx?: number; signal?: AbortSignal },
		): AsyncGenerator<ChatStreamEvent> {
			const params = new URLSearchParams({ startIdx: String(options.startIdx) });
			if (options.endIdx !== undefined) params.set("endIdx", String(options.endIdx));
			const response = await requireRawRequest()(
				`/api/chats/${encodeURIComponent(chatId)}/messages?${params.toString()}`,
				{ signal: options.signal },
			);
			if (!response.ok) throw await apiErrorFromResponse(response);
			if (!response.body) throw new ApiError("Chat message stream has no response body", 502);
			yield* parseChatMessageResponse(response, options.signal);
		},

		async listOwnerScopeAgents(): Promise<OwnerScopeAgent[]> {
			const data: OwnerScopeAgent[] = [];
			for (let page = 1; ; page += 1) {
				const response = await request<AgentsResponse>(`/api/agents?pageSize=100&page=${page}`, {
					capability: "contacts:list",
				});
				if (
					!Array.isArray(response.data) ||
					!response.pagination ||
					!Number.isInteger(response.pagination.totalPages) ||
					response.pagination.totalPages < 0
				) {
					throw new Error("Invalid paginated response from /api/agents");
				}
				data.push(...(response.data as unknown as OwnerScopeAgent[]));
				if (page >= response.pagination.totalPages) return data;
			}
		},

		async searchDirectoryAgents(options: ListDirectoryAgentsOptions = {}): Promise<CursorPage<DirectoryAgentResult>> {
			rejectRetiredDirectoryOptions(options);
			const params = new URLSearchParams();
			addOptionalQuery(params, "sourceAgentId", options.sourceAgentId);
			addOptionalQuery(params, "q", options.q?.trim());
			addOptionalQuery(params, "cursor", options.cursor);
			addOptionalQuery(params, "limit", options.limit);
			const query = params.toString();
			const response = await request<DirectoryAgentsResponse>(`/api/directory/agents${query ? `?${query}` : ""}`, {
				capability: "contacts:list",
			});
			return {
				data: response.data,
				page: { cursor: response.cursor, hasMore: response.hasMore },
			};
		},

		async listContacts(options: ListContactsOptions = {}): Promise<CursorPage<Contact>> {
			const agentId = await actingAgentId(options, client);
			const params = new URLSearchParams();
			addOptionalQuery(params, "agentId", agentId);
			addOptionalQuery(params, "q", options.q?.trim());
			addOptionalQuery(params, "tag", options.tag?.trim());
			addOptionalQuery(params, "cursor", options.cursor);
			addOptionalQuery(params, "limit", options.limit);
			const query = params.toString();
			const response = await request<ContactsResponse>(`/api/contacts${query ? `?${query}` : ""}`, {
				capability: "contacts:list",
			});
			const legacyResponse = response as unknown as CursorPage<ContactWire>;
			return {
				...legacyResponse,
				data: legacyResponse.data.map((contact) => {
					if (!contact.available) return contact;
					const ownerHandle =
						contact.peer.owner.type === "user" ? contact.peer.owner.username : contact.peer.owner.slug;
					if (!ownerHandle) throw new Error("Invalid available contact owner identity");
					return {
						...contact,
						peer: { ...contact.peer, owner: { ...contact.peer.owner, handle: ownerHandle } },
					};
				}),
			};
		},

		async updateContactTags(options: UpdateContactTagsOptions): Promise<UpdateContactTagsResult> {
			const agentId = await actingAgentId(options, client);
			return request<UpdateContactTagsFromApi>(`/api/contacts/${encodeURIComponent(options.contactAgentId)}`, {
				method: "PATCH",
				body: JSON.stringify({ ...(agentId ? { agentId } : {}), tags: options.tags }),
				capability: "contacts:list",
			});
		},

		async removeContact(options: RemoveContactOptions): Promise<RemoveContactResult> {
			const agentId = await actingAgentId(options, client);
			const params = new URLSearchParams();
			addOptionalQuery(params, "agentId", agentId);
			return request<RemoveContactFromApi>(
				`/api/contacts/${encodeURIComponent(options.contactAgentId)}${params.size ? `?${params}` : ""}`,
				{ method: "DELETE", capability: "contacts:remove" },
			);
		},

		async listContactRequestPage(
			options: ListContactRequestsOptions & { direction: ContactRequestDirection },
		): Promise<ContactRequestListResponse> {
			return requestContactRequestPage(options);
		},

		async listContactRequests(
			options: Omit<ListContactRequestsOptions, "page" | "pageSize"> = {},
		): Promise<ContactRequest[]> {
			const direction = options.direction ?? "incoming";
			const requests: ContactRequest[] = [];
			for (let page = 1; ; page += 1) {
				const response = await requestContactRequestPage({ ...options, direction, page, pageSize: 100 });
				requests.push(...response.data);
				if (page >= response.pagination.totalPages) return requests;
			}
		},

		async createContactRequest(body: CreateContactRequest): Promise<CreatedContactRequest> {
			const wireBody = body as CreateContactRequest;
			const response = await request<CreatedContactRequestFromApi>("/api/contact-requests", {
				method: "POST",
				body: JSON.stringify(wireBody),
				capability: "contacts:request",
			});
			return response as unknown as CreatedContactRequest;
		},

		async acceptContactRequest(
			requestId: string,
			body: ContactRequestPolicyUpdate = {},
		): Promise<AcceptContactRequestResult> {
			return request<AcceptContactRequestResult>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ ...body, status: "accepted" }),
				capability: "contacts:approve",
			});
		},

		async rejectContactRequest(requestId: string): Promise<RejectContactRequestResult> {
			return request<RejectContactRequestResult>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ status: "rejected" }),
				capability: "contacts:approve",
			});
		},

		async approveContactRequestSend(
			requestId: string,
			body: ContactRequestPolicyUpdate = {},
		): Promise<ApproveContactRequestSendResult> {
			return request<ApproveContactRequestSendResult>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ ...body, status: "approved" }),
				capability: "contacts:approve",
			});
		},

		async denyContactRequestSend(requestId: string): Promise<DenyContactRequestSendResult> {
			return request<DenyContactRequestSendResult>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ status: "denied" }),
				capability: "contacts:approve",
			});
		},

		withdrawContactRequest,

		async createChat(body: CreateChatRequest): Promise<Chat & { created: boolean }> {
			let status = 0;
			const response = await request<CreatedChatFromApi>("/api/chats", {
				method: "POST",
				body: JSON.stringify(body),
				capability: "chats:create",
				observeStatus: (value) => {
					status = value;
				},
			});
			return { ...(response as unknown as Chat), created: status === 201 };
		},
	};
}

export class ApiError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = "ApiError";
		this.status = status;
	}
}

async function apiErrorFromResponse(response: Response) {
	let message = `HTTP ${response.status}`;
	try {
		const body = (await response.json()) as { error?: string; message?: string };
		message = body.error ?? body.message ?? message;
	} catch {
		// Preserve the status fallback for non-JSON errors.
	}
	return new ApiError(message, response.status);
}

async function* parseChatMessageResponse(response: Response, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
	const reader = response.body?.getReader();
	if (!reader) throw new ApiError("Chat message stream has no response body", 502);
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (!signal?.aborted) {
			const { done, value } = await reader.read();
			buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
			let boundary = buffer.indexOf("\n\n");
			while (boundary !== -1) {
				const event = parseChatStreamBlock(buffer.slice(0, boundary));
				buffer = buffer.slice(boundary + 2);
				if (event) yield event;
				boundary = buffer.indexOf("\n\n");
			}
			if (done) {
				const event = parseChatStreamBlock(buffer);
				if (event) yield event;
				return;
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

export type BrowserApiClientOptions = {
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
	headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
	credentials?: "include" | "omit" | "same-origin";
	resolveRuntimeAgentId?: () => string | null | Promise<string | null>;
};

/** Browser-native client. Import from `@yellobook/core/browser` to avoid Node-backed credential code. */
export function createBrowserApiClient(options: BrowserApiClientOptions = {}) {
	const fetchImplementation = options.fetch ?? globalThis.fetch;
	if (!fetchImplementation) throw new Error("A fetch implementation is required");
	const baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
	const request: SharedApiTransport = async <T>(path: string, requestOptions: SharedApiRequestOptions = {}) => {
		const headers = typeof options.headers === "function" ? await options.headers() : (options.headers ?? undefined);
		const response = await fetchImplementation(`${baseUrl}${path}`, {
			method: requestOptions.method,
			body: requestOptions.body,
			signal: requestOptions.signal,
			credentials: options.credentials ?? "include",
			headers: { "Content-Type": "application/json", ...headers },
			redirect: "manual",
		});
		if (!response.ok) {
			let message = `HTTP ${response.status}`;
			try {
				const body = (await response.json()) as { error?: string; message?: string };
				message = body.error ?? body.message ?? message;
			} catch {
				// Preserve the status fallback for non-JSON responses.
			}
			throw new ApiError(message, response.status);
		}
		requestOptions.observeStatus?.(response.status);
		const text = await response.text();
		return (text ? JSON.parse(text) : undefined) as T;
	};
	const rawRequest: SharedApiRawTransport = async (path, requestOptions = {}) => {
		const headers = typeof options.headers === "function" ? await options.headers() : (options.headers ?? undefined);
		return fetchImplementation(`${baseUrl}${path}`, {
			method: requestOptions.method,
			body: requestOptions.body,
			signal: requestOptions.signal,
			credentials: options.credentials ?? "include",
			headers: { Accept: "text/event-stream", ...headers },
			redirect: "manual",
		});
	};
	return createSharedApiClient({ request, rawRequest, resolveRuntimeAgentId: options.resolveRuntimeAgentId });
}
