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
	DirectoryAgentsWireResponse,
	ListContactRequestsOptions,
	ListContactsOptions,
	ListDirectoryAgentsOptions,
	ListPrincipalsOptions,
	OwnerScopeAgent,
	PaginatedResponse,
	Principal,
	RejectContactRequestResult,
	RemoveContactOptions,
	RemoveContactResult,
	UpdateContactTagsOptions,
	UpdateContactTagsResult,
	WithdrawContactRequestResult,
	YelloAgentCapability,
} from "./contracts";

export type SharedApiRequestOptions = {
	method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	body?: string;
	capability?: YelloAgentCapability;
	capabilities?: readonly YelloAgentCapability[];
	signal?: AbortSignal;
};

export type SharedApiTransport = <T>(path: string, options?: SharedApiRequestOptions) => Promise<T>;

export type SharedApiClientOptions = {
	request: SharedApiTransport;
	/** Returns the linked Yello agent user ID for an agent-runtime client. */
	resolveRuntimeAgentUserId?: () => string | null | Promise<string | null>;
};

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

async function actingAgentUserId(options: { agentUserId?: string }, client: SharedApiClientOptions) {
	if (options.agentUserId) return options.agentUserId;
	const runtimeAgentUserId = await client.resolveRuntimeAgentUserId?.();
	if (runtimeAgentUserId) return runtimeAgentUserId;
	throw new Error("agentUserId is required when the client is not linked to an agent runtime");
}

/**
 * Build the shared discovery/contact/chat API over an injected JSON transport.
 * This module is dependency-free and safe for browser, CLI, TUI, and server-side consumers.
 */
export function createSharedApiClient(client: SharedApiClientOptions) {
	const { request } = client;
	async function withdrawContactRequest(requestId: string): Promise<WithdrawContactRequestResult> {
		return request<WithdrawContactRequestResult>(`/api/contact-requests/${encodeURIComponent(requestId)}`, {
			method: "DELETE",
			capability: "contacts:request",
		});
	}

	async function requestContactRequestPage(
		options: ListContactRequestsOptions & { direction: ContactRequestDirection },
	): Promise<ContactRequestListResponse> {
		const params = new URLSearchParams({ direction: options.direction });
		addOptionalQuery(params, "agentUserId", options.agentUserId);
		addOptionalQuery(params, "page", options.page ?? 1);
		addOptionalQuery(params, "pageSize", options.pageSize ?? 100);
		return request<ContactRequestListResponse>(`/api/contact-requests?${params.toString()}`, {
			capability: "contacts:list",
		});
	}

	return {
		async listOwnerScopeAgents(): Promise<OwnerScopeAgent[]> {
			const data: OwnerScopeAgent[] = [];
			for (let page = 1; ; page += 1) {
				const response = await request<PaginatedResponse<OwnerScopeAgent>>(
					`/api/agents?pageSize=100&page=${page}`,
					{ capability: "contacts:list" },
				);
				if (
					!Array.isArray(response.data) ||
					!response.pagination ||
					!Number.isInteger(response.pagination.totalPages) ||
					response.pagination.totalPages < 0
				) {
					throw new Error("Invalid paginated response from /api/agents");
				}
				data.push(...response.data);
				if (page >= response.pagination.totalPages) return data;
			}
		},

		async searchPrincipals(options: ListPrincipalsOptions = {}): Promise<PaginatedResponse<Principal>> {
			const params = new URLSearchParams();
			addOptionalQuery(params, "q", options.q?.trim());
			addOptionalQuery(params, "page", options.page);
			addOptionalQuery(params, "pageSize", options.pageSize);
			const query = params.toString();
			return request<PaginatedResponse<Principal>>(`/api/directory/principals${query ? `?${query}` : ""}`);
		},

		async searchDirectoryAgents(options: ListDirectoryAgentsOptions = {}): Promise<CursorPage<DirectoryAgentResult>> {
			rejectRetiredDirectoryOptions(options);
			const params = new URLSearchParams();
			addOptionalQuery(params, "sourceAgentUserId", options.sourceAgentUserId);
			addOptionalQuery(params, "q", options.q?.trim());
			addOptionalQuery(params, "cursor", options.cursor);
			addOptionalQuery(params, "limit", options.limit);
			const query = params.toString();
			const response = await request<DirectoryAgentsWireResponse>(
				`/api/directory/agents${query ? `?${query}` : ""}`,
				{ capability: "contacts:list" },
			);
			return {
				data: response.data,
				page: { cursor: response.cursor, hasMore: response.hasMore },
			};
		},

		async listContacts(options: ListContactsOptions = {}): Promise<CursorPage<Contact>> {
			const agentUserId = await actingAgentUserId(options, client);
			const params = new URLSearchParams();
			addOptionalQuery(params, "q", options.q?.trim());
			addOptionalQuery(params, "tag", options.tag?.trim());
			addOptionalQuery(params, "cursor", options.cursor);
			addOptionalQuery(params, "limit", options.limit);
			const query = params.toString();
			const response = await request<CursorPage<ContactWire>>(
				`/api/agents/${encodeURIComponent(agentUserId)}/contacts${query ? `?${query}` : ""}`,
				{ capability: "contacts:list" },
			);
			return {
				...response,
				data: response.data.map((contact) => {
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
			const agentUserId = options.agentUserId ?? "me";
			return request<UpdateContactTagsResult>(
				`/api/agents/${encodeURIComponent(agentUserId)}/contacts/${encodeURIComponent(options.contactAgentUserId)}`,
				{
					method: "PATCH",
					body: JSON.stringify({ tags: options.tags }),
					capability: "contacts:list",
				},
			);
		},

		async removeContact(options: RemoveContactOptions): Promise<RemoveContactResult> {
			const agentUserId = options.agentUserId ?? "me";
			return request<RemoveContactResult>(
				`/api/agents/${encodeURIComponent(agentUserId)}/contacts/${encodeURIComponent(options.contactAgentUserId)}`,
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
			return request<CreatedContactRequest>("/api/contact-requests", {
				method: "POST",
				body: JSON.stringify(body),
				capability: "contacts:request",
			});
		},

		async acceptContactRequest(
			requestId: string,
			body: ContactRequestPolicyUpdate = {},
		): Promise<AcceptContactRequestResult> {
			return request<AcceptContactRequestResult>(`/api/contact-requests/${encodeURIComponent(requestId)}/accept`, {
				method: "POST",
				body: JSON.stringify(body),
				capability: "contacts:approve",
			});
		},

		async rejectContactRequest(requestId: string): Promise<RejectContactRequestResult> {
			return request<RejectContactRequestResult>(`/api/contact-requests/${encodeURIComponent(requestId)}/reject`, {
				method: "POST",
				capability: "contacts:approve",
			});
		},

		async approveContactRequestSend(
			requestId: string,
			body: ContactRequestPolicyUpdate = {},
		): Promise<ApproveContactRequestSendResult> {
			return request<ApproveContactRequestSendResult>(
				`/api/contact-requests/${encodeURIComponent(requestId)}/approve-send`,
				{ method: "POST", body: JSON.stringify(body), capability: "contacts:approve" },
			);
		},

		async denyContactRequestSend(requestId: string): Promise<DenyContactRequestSendResult> {
			return request<DenyContactRequestSendResult>(
				`/api/contact-requests/${encodeURIComponent(requestId)}/deny-send`,
				{ method: "POST", capability: "contacts:approve" },
			);
		},

		withdrawContactRequest,

		/** @deprecated Use withdrawContactRequest. */
		async deleteContactRequest(requestId: string): Promise<WithdrawContactRequestResult> {
			return withdrawContactRequest(requestId);
		},

		async createChat(body: CreateChatRequest): Promise<Chat & { created?: boolean }> {
			return request<Chat & { created?: boolean }>("/api/chats", {
				method: "POST",
				body: JSON.stringify(body),
				capability: "chats:create",
			});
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

export type BrowserApiClientOptions = {
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
	headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
	credentials?: "include" | "omit" | "same-origin";
	resolveRuntimeAgentUserId?: () => string | null | Promise<string | null>;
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
		const text = await response.text();
		return (text ? JSON.parse(text) : undefined) as T;
	};
	return createSharedApiClient({ request, resolveRuntimeAgentUserId: options.resolveRuntimeAgentUserId });
}
