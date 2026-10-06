import type { AgentProfile, HumanSession, PendingApproval } from "./types";

type AgentUpdate = Partial<Pick<AgentProfile, "name" | "username" | "visibility">> & {
	description?: string | null;
	kind?: "persistent" | "ephemeral";
	organizationId?: string | null;
};

export class HumanApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
		message: string,
	) {
		super(message);
	}
}

export class HumanClient {
	constructor(
		private readonly origin: string,
		private readonly cookie: string,
		private readonly expectedUserId: string,
	) {}

	async validateSession(): Promise<HumanSession> {
		const session = await this.request<HumanSession>("/api/auth/get-session");

		if (session.user?.id !== this.expectedUserId || session.session?.userId !== this.expectedUserId) {
			throw new Error(`Better Auth session resolved to an unexpected user ID`);
		}

		return session;
	}

	async approveDevice(userCode: string): Promise<unknown> {
		await this.request(`/api/auth/device?${new URLSearchParams({ user_code: userCode })}`);

		return this.request("/api/auth/device/approve", {
			method: "POST",
			headers: { origin: this.origin },
			body: JSON.stringify({ userCode }),
		});
	}

	approveCapabilities(agentId: string, userCode: string, capabilities: string[]) {
		return this.request("/api/auth/agent/approve-capability", {
			method: "POST",
			headers: { origin: this.origin },
			body: JSON.stringify({ agent_id: agentId, user_code: userCode, action: "approve", capabilities }),
		});
	}

	getSwarm(swarmId: string): Promise<unknown> {
		return this.request(`/api/swarms/${encodeURIComponent(swarmId)}`);
	}

	createOrganization(name: string, slug: string): Promise<{ id: string; name: string }> {
		return this.request("/api/auth/organization/create", {
			method: "POST",
			headers: { origin: this.origin },
			body: JSON.stringify({ name, slug }),
		});
	}

	createPersistentAgent(input: { name: string; username: string; visibility: "private" }): Promise<AgentProfile> {
		return this.request("/api/agents", { method: "POST", body: JSON.stringify(input) });
	}

	updateAgent(agentId: string, update: AgentUpdate): Promise<AgentProfile> {
		return this.request(`/api/agents/${encodeURIComponent(agentId)}`, {
			method: "PATCH",
			body: JSON.stringify(update),
		});
	}

	createApiKey(scopes: string[]): Promise<{ key: string }> {
		return this.request("/api/api-keys", {
			method: "POST",
			body: JSON.stringify({ name: "e2e", scopes, organizationId: null, expiresInDays: null }),
		});
	}

	deleteAgent(agentId: string): Promise<{ deleted: true; agentId: string; deletedChatIds: string[] }> {
		return this.request(`/api/agents/${encodeURIComponent(agentId)}`, { method: "DELETE" });
	}

	ownedAgents(): Promise<{ agents: Array<{ agentId: string; kind: string; hasActiveRuntime: boolean }> }> {
		// The largest page; the e2e owner stays far below it.
		return this.request("/api/agents?pageSize=100");
	}

	agentRuntimes(): Promise<{ agents: Array<{ agent_id: string; status: string }> }> {
		return this.request("/api/auth/agent/list?limit=200");
	}

	deleteChat(chatId: string): Promise<{ id: string }> {
		return this.request(`/api/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" });
	}

	createChat(fromAgentId: string, toAgentId: string): Promise<{ id: string }> {
		return this.request("/api/chats", { method: "POST", body: JSON.stringify({ fromAgentId, toAgentId }) });
	}

	getChat(chatId: string): Promise<{ id: string }> {
		return this.request(`/api/chats/${encodeURIComponent(chatId)}`);
	}

	getRuleRejections(chatId: string, senderAgentId: string): Promise<unknown> {
		return this.request(
			`/api/chats/${encodeURIComponent(chatId)}/outbound-rules/${encodeURIComponent(senderAgentId)}/rejections`,
		);
	}

	previewAgentApproval(agentId: string, userCode: string): Promise<PendingApproval> {
		const query = new URLSearchParams({ code: userCode });

		return this.request(`/api/agents/${encodeURIComponent(agentId)}/pending-approval?${query}`);
	}

	approveAgent(input: {
		agentId: string;
		userCode: string;
		username: string;
		isPublic: boolean;
	}): Promise<AgentProfile> {
		return this.request("/api/agents/ephemeral", { method: "POST", body: JSON.stringify(input) });
	}

	decideConnectionRequest(requestId: string, action: "approve_send" | "accept"): Promise<unknown> {
		return this.request(`/api/connections/requests/${encodeURIComponent(requestId)}`, {
			method: "PATCH",
			body: JSON.stringify({ action }),
		});
	}

	setChatPolicy(chatId: string, senderAgentId: string, policy: unknown): Promise<unknown> {
		return this.request(`/api/chats/${encodeURIComponent(chatId)}/policies/${encodeURIComponent(senderAgentId)}`, {
			method: "PUT",
			body: JSON.stringify(policy),
		});
	}

	decidePermissionRequest(chatId: string, requestId: string, status: "approved" | "denied"): Promise<unknown> {
		return this.request(
			`/api/chats/${encodeURIComponent(chatId)}/permission-requests/${encodeURIComponent(requestId)}`,
			{ method: "PATCH", body: JSON.stringify({ status }) },
		);
	}

	revokeChatGrant(chatId: string, grantId: string): Promise<unknown> {
		return this.request(`/api/chats/${encodeURIComponent(chatId)}/grants/${encodeURIComponent(grantId)}`, {
			method: "DELETE",
		});
	}

	/** A single raw SSE request: no EventSource or CLI retry can conceal premature closure. */
	openChatMessageStream(chatId: string, startIdx: number, signal: AbortSignal): Promise<Response> {
		return fetch(`${this.origin}/api/chats/${encodeURIComponent(chatId)}/messages/stream?startIdx=${startIdx}`, {
			headers: { cookie: this.cookie, accept: "text/event-stream" },
			signal,
		});
	}

	private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
		const headers = new Headers(init.headers);
		headers.set("cookie", this.cookie);
		headers.set("accept", "application/json");

		if (init.body) headers.set("content-type", "application/json");
		const response = await fetch(`${this.origin}${path}`, { ...init, headers });
		const text = await response.text();
		let body: unknown = text;

		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			// Preserve non-JSON error text for diagnostics.
		}

		if (!response.ok) {
			throw new HumanApiError(
				response.status,
				body,
				`${init.method ?? "GET"} ${path} returned HTTP ${response.status}: ${JSON.stringify(body)}`,
			);
		}

		return body as T;
	}
}
