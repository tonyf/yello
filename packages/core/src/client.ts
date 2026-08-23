import type { ApiType } from "@yellobook/server";
import type { hc, InferResponseType } from "hono/client";
import type {
	AcceptConnectionRequestResult,
	ApproveConnectionRequestSendResult,
	Chat,
	ConnectionListPage,
	ConnectionRequestDirection,
	ConnectionRequestListPage,
	ConnectionRequestPolicyUpdate,
	CreateChatRequest,
	CreateConnectionRequest,
	CreatedConnectionRequest,
	DenyConnectionRequestSendResult,
	ListConnectionRequestsOptions,
	ListConnectionsOptions,
	OwnerScopeAgent,
	RejectConnectionRequestResult,
	RemoveConnectionOptions,
	RemoveConnectionResult,
	UpdateConnectionPreferenceOptions,
	UpdateConnectionPreferenceResult,
	WithdrawConnectionRequestResult,
	YelloAgentCapability,
} from "./contracts";
import { type ChatMessage, type ChatStreamEvent, parseChatRecord, parseChatStreamBlock } from "./s2-chat";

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

export const STALE_SEND_EPOCH_CODE = "stale_send_epoch";

export function isStaleSendEpochError(error: unknown): error is ApiError {
	return error instanceof ApiError && error.status === 409 && error.code === STALE_SEND_EPOCH_CODE;
}

export async function sendChatMessageWithRetry(
	send: (body: { content: string; clientMessageId: string }) => Promise<SendChatMessageResult>,
	body: { content: string; clientMessageId?: string },
) {
	const ownsMessageId = body.clientMessageId === undefined;
	let clientMessageId = body.clientMessageId ?? crypto.randomUUID();
	let sameKeyRetryAvailable = true;
	let epochRotationAvailable = ownsMessageId;
	for (;;) {
		try {
			return await send({ content: body.content, clientMessageId });
		} catch (error) {
			if (epochRotationAvailable && isStaleSendEpochError(error)) {
				clientMessageId = crypto.randomUUID();
				epochRotationAvailable = false;
				sameKeyRetryAvailable = true;
				continue;
			}
			const transient = !(error instanceof ApiError) || error.status >= 500;
			if (!sameKeyRetryAvailable || !transient) throw error;
			sameKeyRetryAvailable = false;
		}
	}
}
export type ChatCursorResult = {
	cursor: { id: string; chatId: string; agentId: string; lastReadSeqNum: number; updatedAt: string };
	tail: ChatStreamPosition;
};
/** One page of existing chat records; the caller has caught up once the last seqNum + 1 reaches tail.seqNum. */
export type ChatMessagePage = {
	data: ChatStreamEvent[];
	tail: ChatStreamPosition;
};

export type SharedApiClientOptions = {
	request: SharedApiTransport;
	rawRequest?: SharedApiRawTransport;
};

type TypedApiClient = ReturnType<typeof hc<ApiType>>;
type AgentsResponse = { data: OwnerScopeAgent[]; pagination: { totalPages: number } };
type ConnectionRequestListResponseFromApi = InferResponseType<TypedApiClient["connections"]["requests"]["$get"], 200>;
type CreatedConnectionRequestFromApi = InferResponseType<TypedApiClient["connections"]["requests"]["$post"], 201>;
type CreatedChatFromApi = InferResponseType<TypedApiClient["chats"]["$post"], 201>;
type WithdrawConnectionRequestFromApi = InferResponseType<
	TypedApiClient["connections"]["requests"][":id"]["$delete"],
	200
>;

function addOptionalQuery(params: URLSearchParams, key: string, value: string | number | undefined) {
	if (value !== undefined && value !== "") params.set(key, String(value));
}

/**
 * Build the shared discovery/connection/chat API over an injected JSON transport.
 * This module is dependency-free and safe for browser, CLI, TUI, and server-side consumers.
 */
export function createSharedApiClient(client: SharedApiClientOptions) {
	const { request } = client;
	const requireRawRequest = () => {
		if (!client.rawRequest) throw new Error("This client does not support streaming responses");
		return client.rawRequest;
	};
	async function withdrawConnectionRequest(requestId: string): Promise<WithdrawConnectionRequestResult> {
		return request<WithdrawConnectionRequestFromApi>(`/api/connections/requests/${encodeURIComponent(requestId)}`, {
			method: "DELETE",
		});
	}

	async function requestConnectionRequestPage(
		options: ListConnectionRequestsOptions & { direction: ConnectionRequestDirection },
	): Promise<ConnectionRequestListPage> {
		const params = new URLSearchParams({ direction: options.direction });
		addOptionalQuery(params, "page", options.page ?? 1);
		addOptionalQuery(params, "pageSize", options.pageSize ?? 100);
		return (await request<ConnectionRequestListResponseFromApi>(
			`/api/connections/requests?${params.toString()}`,
		)) as ConnectionRequestListPage;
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
		async sendChatMessage(
			chatId: string,
			body: { content: string; clientMessageId?: string },
		): Promise<SendChatMessageResult> {
			return sendChatMessageWithRetry(
				(sendBody) =>
					request<SendChatMessageResult>(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
						method: "POST",
						body: JSON.stringify(sendBody),
						capability: "chats:send",
					}),
				body,
			);
		},

		/** Agent credentials only. A missing cursor is represented as null. */
		async getChatCursor(chatId: string): Promise<ChatCursorResult | null> {
			try {
				return await request<ChatCursorResult>(`/api/chats/${encodeURIComponent(chatId)}/cursor`, {
					capability: "chats:read",
				});
			} catch (error) {
				if (error instanceof ApiError && error.status === 404) return null;
				throw error;
			}
		},

		/**
		 * Read a page of existing records from `startIdx`; a `startIdx` at or past the tail returns
		 * an empty page. Only the server persists agent cursor progress.
		 */
		async listChatMessages(
			chatId: string,
			options: { startIdx?: number; limit?: number; signal?: AbortSignal } = {},
		): Promise<ChatMessagePage> {
			const params = new URLSearchParams();
			addOptionalQuery(params, "startIdx", options.startIdx);
			addOptionalQuery(params, "limit", options.limit);
			const page = await request<{ data: { seqNum: number; body: string }[]; tail: ChatStreamPosition }>(
				`/api/chats/${encodeURIComponent(chatId)}/messages?${params.toString()}`,
				{ capability: "chats:read", signal: options.signal },
			);
			return {
				data: page.data.map((record) => parseChatRecord(record.seqNum, record.body)),
				tail: page.tail,
			};
		},

		/**
		 * Follow records live from `startIdx` until aborted; a `startIdx` beyond the tail attaches
		 * at the tail. Only the server persists agent cursor progress.
		 */
		async *readChatMessages(
			chatId: string,
			options: { startIdx: number; signal?: AbortSignal },
		): AsyncGenerator<ChatStreamEvent> {
			const params = new URLSearchParams({ startIdx: String(options.startIdx) });
			const response = await requireRawRequest()(
				`/api/chats/${encodeURIComponent(chatId)}/messages/stream?${params.toString()}`,
				{ capability: "chats:read", signal: options.signal },
			);
			if (!response.ok) throw await apiErrorFromResponse(response);
			if (!response.body) throw new ApiError("Chat message stream has no response body", 502);
			yield* parseChatMessageResponse(response, options.signal);
		},

		async listOwnerScopeAgents(): Promise<OwnerScopeAgent[]> {
			const data: OwnerScopeAgent[] = [];
			for (let page = 1; ; page += 1) {
				const response = await request<AgentsResponse>(`/api/agents?pageSize=100&page=${page}`, {
					capability: "profile:read",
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

		async listConnections(options: ListConnectionsOptions = {}): Promise<ConnectionListPage> {
			const params = new URLSearchParams();
			addOptionalQuery(params, "q", options.q?.trim());
			addOptionalQuery(params, "page", options.page);
			addOptionalQuery(params, "pageSize", options.pageSize);
			const query = params.toString();
			return request<ConnectionListPage>(`/api/connections${query ? `?${query}` : ""}`, {
				capability: "connections:list",
			});
		},

		async updateConnectionPreference(
			options: UpdateConnectionPreferenceOptions,
		): Promise<UpdateConnectionPreferenceResult> {
			return request<UpdateConnectionPreferenceResult>(
				`/api/connections/${encodeURIComponent(options.peerUserId)}`,
				{
					method: "PATCH",
					body: JSON.stringify({ tags: options.tags, policy: options.policy }),
				},
			);
		},

		async removeConnection(options: RemoveConnectionOptions): Promise<RemoveConnectionResult> {
			return request<RemoveConnectionResult>(`/api/connections/${encodeURIComponent(options.peerUserId)}`, {
				method: "DELETE",
			});
		},

		async listConnectionRequestPage(
			options: ListConnectionRequestsOptions & { direction: ConnectionRequestDirection },
		): Promise<ConnectionRequestListPage> {
			return requestConnectionRequestPage(options);
		},

		async createConnectionRequest(body: CreateConnectionRequest): Promise<CreatedConnectionRequest> {
			const response = await request<CreatedConnectionRequestFromApi>("/api/connections/requests", {
				method: "POST",
				body: JSON.stringify(body),
				capability: "connections:request",
			});
			return response as CreatedConnectionRequest;
		},

		async acceptConnectionRequest(
			requestId: string,
			body: ConnectionRequestPolicyUpdate = {},
		): Promise<AcceptConnectionRequestResult> {
			return request<AcceptConnectionRequestResult>(`/api/connections/requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ ...body, status: "accepted" }),
			});
		},

		async rejectConnectionRequest(requestId: string): Promise<RejectConnectionRequestResult> {
			return request<RejectConnectionRequestResult>(`/api/connections/requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ status: "rejected" }),
			});
		},

		async approveConnectionRequestSend(
			requestId: string,
			body: ConnectionRequestPolicyUpdate = {},
		): Promise<ApproveConnectionRequestSendResult> {
			return request<ApproveConnectionRequestSendResult>(
				`/api/connections/requests/${encodeURIComponent(requestId)}`,
				{
					method: "PATCH",
					body: JSON.stringify({ ...body, status: "send_approved" }),
				},
			);
		},

		async denyConnectionRequestSend(requestId: string): Promise<DenyConnectionRequestSendResult> {
			return request<DenyConnectionRequestSendResult>(`/api/connections/requests/${encodeURIComponent(requestId)}`, {
				method: "PATCH",
				body: JSON.stringify({ status: "send_denied" }),
			});
		},

		withdrawConnectionRequest,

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
	readonly code?: string;
	/** The parsed JSON error body, when the response carried one (e.g. permission_required includes `requests`). */
	readonly details: unknown;
	/** The server's X-Request-Id for this response, for support/log correlation. */
	readonly requestId?: string;

	constructor(message: string, status: number, details?: unknown, requestId?: string) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.details = details;
		this.requestId = requestId;
		this.code =
			details && typeof details === "object" && typeof (details as { code?: unknown }).code === "string"
				? (details as { code: string }).code
				: undefined;
	}
}

async function apiErrorFromResponse(response: Response) {
	let message = `HTTP ${response.status}`;
	let details: unknown;
	try {
		const body = (await response.json()) as { error?: string; message?: string };
		message = body.error ?? body.message ?? message;
		details = body;
	} catch {
		// Preserve the status fallback for non-JSON errors.
	}
	return new ApiError(message, response.status, details, response.headers.get("x-request-id") ?? undefined);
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
		if (!response.ok) throw await apiErrorFromResponse(response);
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
	return createSharedApiClient({ request, rawRequest });
}
