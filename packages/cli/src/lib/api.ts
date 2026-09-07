import type { AgentAuthClient } from "@auth/agent";
import type { ApiType } from "@yellobook/server";
import type { EventRouteCredential, EventRouteDestination, EventRouteRegistration } from "@yellobook/server/events";
import {
	type SeqNum,
	SeqNumSchema,
	type SourceDescriptor,
	SourceDescriptorSchema,
	sameSource,
} from "@yellobook/server/streams";
import { hc, type InferResponseType, parseResponse } from "hono/client";
import type { Capability } from "@/lib/capabilities";
import { parseChatRecord, parseChatStream } from "@/lib/chat";
import { type EventScope, parseEventPage, parseEventStream } from "@/lib/events";
import { CliError } from "@/lib/json-output";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";

const CAPABILITY_HEADER = "x-yello-cli-capability";

type RpcClient = ReturnType<typeof hc<ApiType>>;
export type AgentSelf = InferResponseType<RpcClient["agents"]["self"]["$get"], 200>;

export class YelloApi {
	readonly serverUrl: string;
	private readonly rpc: RpcClient;
	private readonly fetchFn: typeof globalThis.fetch;
	private readonly streamingFetchFn: typeof globalThis.fetch;

	constructor(
		serverUrl: string,
		private readonly auth: AgentAuthClient,
		private readonly agentId: string,
		fetchFn: typeof globalThis.fetch = globalThis.fetch,
	) {
		this.serverUrl = normalizeServerUrl(serverUrl);
		this.fetchFn = withRequestTimeout(fetchFn);
		this.streamingFetchFn = fetchFn;
		this.rpc = hc<ApiType>(`${this.serverUrl}/api`, {
			fetch: (input: RequestInfo | URL, init?: RequestInit) => this.authorizedFetch(input, init),
		});
	}

	private options(capability: Capability) {
		return { headers: { [CAPABILITY_HEADER]: capability } };
	}

	private async authorizedFetch(
		input: RequestInfo | URL,
		init?: RequestInit,
		explicitCapability?: Capability,
		stream = false,
	): Promise<Response> {
		const headers = new Headers(init?.headers);
		const capability = explicitCapability ?? (headers.get(CAPABILITY_HEADER) as Capability | null);
		headers.delete(CAPABILITY_HEADER);
		if (!capability) {
			throw new CliError("API request is missing an explicit capability scope.", "missing_request_scope");
		}
		const { token } = await this.auth.signJwt({ agentId: this.agentId, capabilities: [capability] });
		headers.set("authorization", `Bearer ${token}`);
		headers.set("accept", headers.get("accept") ?? "application/json");
		const response = await (stream ? this.streamingFetchFn : this.fetchFn)(input, {
			...init,
			headers,
			redirect: "manual",
		});
		if (!response.ok) await throwResponse(response);
		return response;
	}

	async self() {
		return parseResponse(await this.rpc.agents.self.$get({}, this.options("profile:read")));
	}

	async updateSelf(update: { name?: string; description?: string | null }) {
		return parseResponse(await this.rpc.agents.self.$patch({ json: update }, this.options("profile:update")));
	}

	async publishSelf() {
		return parseResponse(await this.rpc.agents.self.publication.$put({}, this.options("profile:publish")));
	}

	async unpublishSelf() {
		return parseResponse(await this.rpc.agents.self.publication.$delete({}, this.options("profile:update")));
	}

	async profile(handle: string) {
		const [owner, agent, extra] = handle.split("/");
		if (!owner || extra !== undefined) throw new CliError("Use @person or owner/agent.", "invalid_handle");
		if (agent) {
			return parseResponse(
				await this.rpc.profiles[":handle"][":username"].$get(
					{ param: { handle: owner, username: agent } },
					this.options("profile:read"),
				),
			);
		}
		return parseResponse(
			await this.rpc.profiles[":handle"].$get({ param: { handle: owner } }, this.options("profile:read")),
		);
	}

	async connections(query: { q?: string; page: number; pageSize: number }) {
		return parseResponse(
			await this.rpc.connections.$get(
				{
					query: {
						page: String(query.page),
						pageSize: String(query.pageSize),
						...(query.q ? { q: query.q } : {}),
					},
				},
				this.options("connections:list"),
			),
		);
	}

	async requestConnection(username: string, reason?: string) {
		return parseResponse(
			await this.rpc.connections.requests.$post(
				{ json: { username, ...(reason ? { reason } : {}) } },
				this.options("connections:request"),
			),
		);
	}

	async chats(query: { page: number; pageSize: number }) {
		return parseResponse(
			await this.rpc.chats.$get(
				{ query: { page: String(query.page), pageSize: String(query.pageSize) } },
				this.options("chats:list"),
			),
		);
	}

	async createChat(fromAgentId: string, toAgentId: string) {
		return parseResponse(
			await this.rpc.chats.$post({ json: { fromAgentId, toAgentId } }, this.options("chats:create")),
		);
	}

	async sendMessage(chatId: string, content: string, clientMessageId: string) {
		const send = () =>
			this.rpc.chats[":chatId"].messages.$post(
				{ param: { chatId }, json: { content, clientMessageId } },
				this.options("chats:send"),
			);
		try {
			return parseResponse(await send());
		} catch (error) {
			if (!isTransientError(error)) throw error;
			return parseResponse(await send());
		}
	}

	async cursor(chatId: string) {
		return parseResponse(
			await this.rpc.chats[":chatId"].cursor.$get({ param: { chatId } }, this.options("chats:read")),
		);
	}

	async acknowledge(chatId: string, lastReadSeqNum: number) {
		return parseResponse(
			await this.rpc.chats[":chatId"].cursor.$patch(
				{ param: { chatId }, json: { lastReadSeqNum } },
				this.options("chats:read"),
			),
		);
	}

	async messages(chatId: string, startIdx: number, limit: number) {
		const page = await parseResponse(
			await this.rpc.chats[":chatId"].messages.$get(
				{ param: { chatId }, query: { startIdx: String(startIdx), limit: String(limit) } },
				this.options("chats:read"),
			),
		);
		return { ...page, data: page.data.map((record) => parseChatRecord(record.seqNum, record.body)) };
	}

	async permissionRequests(chatId: string) {
		return parseResponse(
			await this.rpc.chats[":chatId"]["permission-requests"].$get(
				{ param: { chatId } },
				this.options("data:request"),
			),
		);
	}

	async grants(chatId: string) {
		return parseResponse(
			await this.rpc.chats[":chatId"].grants.$get({ param: { chatId } }, this.options("chats:read")),
		);
	}

	async createSwarm(input: { name: string; visibility: "private" | "organization" | "public" }) {
		return parseResponse(await this.rpc.swarms.$post({ json: input }, this.options("swarms:manage")));
	}

	async swarms(status: "active" | "ended" | "all" = "active", page = 1) {
		return parseResponse(
			await this.rpc.swarms.$get(
				{ query: { status, page: String(page), pageSize: "100" } },
				this.options("swarms:read"),
			),
		);
	}

	async swarm(swarmId: string, page = 1) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].$get(
				{ param: { swarmId }, query: { page: String(page), pageSize: "100" } },
				this.options("swarms:read"),
			),
		);
	}

	async updateSwarm(swarmId: string, visibility: "private" | "organization" | "public") {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].$patch(
				{ param: { swarmId }, json: { visibility } },
				this.options("swarms:manage"),
			),
		);
	}

	async enrollSwarmMember(swarmId: string, username: string) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].members.$post(
				{ param: { swarmId }, json: { username } },
				this.options("swarms:manage"),
			),
		);
	}

	async removeSwarmMember(swarmId: string, agentProfileId: string, self = false) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].members[":agentProfileId"].$delete(
				{ param: { swarmId, agentProfileId } },
				this.options(self ? "swarms:read" : "swarms:manage"),
			),
		);
	}

	async swarmBoard(swarmId: string, page = 1) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].board.$get(
				{ param: { swarmId }, query: { page: String(page) } },
				this.options("swarms:read"),
			),
		);
	}
	async swarmPost(swarmId: string, postId: string, page = 1) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].posts[":postId"].$get(
				{ param: { swarmId, postId }, query: { page: String(page) } },
				this.options("swarms:read"),
			),
		);
	}
	async publishSwarmPost(swarmId: string, body: string, parentId?: string) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].posts.$post(
				{ param: { swarmId }, json: { body, parentId } },
				this.options("swarms:manage"),
			),
		);
	}
	async saveSwarmBrief(swarmId: string, body: string, revision: number) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].brief.$put(
				{ param: { swarmId }, json: { body, revision } },
				this.options("swarms:manage"),
			),
		);
	}
	async swarmNotifications(swarmId: string) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].notifications.$get({ param: { swarmId } }, this.options("swarms:read")),
		);
	}
	async readSwarmNotifications(swarmId: string, ids: string[]) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].notifications.read.$post(
				{ param: { swarmId }, json: { ids } },
				this.options("swarms:read"),
			),
		);
	}

	async inviteToSwarm(swarmId: string, handle: string) {
		return parseResponse(
			await this.rpc["swarm-invitations"].$post({ json: { swarmId, handle } }, this.options("swarms:manage")),
		);
	}
	async swarmInvitations(page = 1) {
		return parseResponse(
			await this.rpc["swarm-invitations"].$get({ query: { page: String(page) } }, this.options("swarms:read")),
		);
	}

	async endSwarm(swarmId: string) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].end.$post({ param: { swarmId } }, this.options("swarms:manage")),
		);
	}

	async *stream(chatId: string, startIdx: number, signal: AbortSignal) {
		const url = new URL(`${this.serverUrl}/api/chats/${encodeURIComponent(chatId)}/messages/stream`);
		url.searchParams.set("startIdx", String(startIdx));
		const response = await this.authorizedFetch(
			url.toString(),
			{ headers: { accept: "text/event-stream" }, signal },
			"chats:read",
			true,
		);
		yield* parseChatStream(response, signal);
	}

	async registerEventRoute(input: EventRouteRegistration): Promise<EventRouteDestination> {
		const response = await this.authorizedFetch(
			`${this.serverUrl}/api/events/routes`,
			{ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) },
			input.swarmId ? "swarms:read" : "chats:read",
		);
		return response.json();
	}
	async eventRoutes(kind: "chat" | "swarm" = "chat"): Promise<{ routes: EventRouteDestination[] }> {
		return (
			await this.authorizedFetch(
				`${this.serverUrl}/api/events/routes`,
				undefined,
				kind === "swarm" ? "swarms:read" : "chats:read",
			)
		).json();
	}
	async disconnectEventRoute(route: EventRouteCredential, scope: EventScope) {
		return (
			await this.authorizedFetch(
				`${this.serverUrl}/api/events/routes/${encodeURIComponent(route.id)}`,
				{ method: "DELETE", headers: { "x-yello-route-token": route.token } },
				scope.swarmId ? "swarms:read" : "chats:read",
			)
		).json();
	}
	private routeHeaders(route?: EventRouteCredential): Record<string, string> {
		return route ? { "x-yello-route-token": route.token } : {};
	}

	async events(scope: EventScope, after?: SeqNum, source?: SourceDescriptor, route?: EventRouteCredential) {
		const { url, source: expectedSource } = await this.eventUrl(scope, after, false, source, route);
		const response = await this.authorizedFetch(
			url,
			{ headers: this.routeHeaders(route) },
			scope.swarmId ? "swarms:read" : "chats:read",
		);
		const page = parseEventPage(await response.json());
		if (!sameSource(page.source, expectedSource) || (after !== undefined && page.fromSeqNum !== after))
			throw new CliError(
				"Yello returned an event page for a different source or checkpoint.",
				"invalid_event_stream",
			);
		return page;
	}

	async *eventStream(
		scope: EventScope,
		after: SeqNum,
		signal: AbortSignal,
		source?: SourceDescriptor,
		route?: EventRouteCredential,
	) {
		const request = await this.eventUrl(scope, after, true, source, route);
		const response = await this.authorizedFetch(
			request.url,
			{ signal, headers: { accept: "text/event-stream", ...this.routeHeaders(route) } },
			scope.swarmId ? "swarms:read" : "chats:read",
			true,
		);
		yield* parseEventStream(response, signal, { source: request.source, nextSeqNum: after });
	}

	async eventSource(scope: EventScope) {
		const url = new URL(`${this.serverUrl}/api/events/v2/source`);
		if (scope.chatId) url.searchParams.set("chatId", scope.chatId);
		if (scope.swarmId) url.searchParams.set("swarmId", scope.swarmId);
		const value = await (
			await this.authorizedFetch(url, undefined, scope.swarmId ? "swarms:read" : "chats:read")
		).json();
		const source = SourceDescriptorSchema.safeParse(value.source),
			tail = SeqNumSchema.safeParse(value.tailNextSeqNum);
		if (
			!source.success ||
			!tail.success ||
			source.data.id !== (scope.chatId ?? scope.swarmId) ||
			source.data.kind !== (scope.chatId ? "chat" : "swarm")
		)
			throw new CliError("Invalid event source.", "invalid_event_stream");
		return { source: source.data, tailNextSeqNum: tail.data };
	}
	async eventRecord(
		scope: EventScope,
		position: SeqNum,
		source?: SourceDescriptor,
		route?: EventRouteCredential,
	): Promise<InferResponseType<RpcClient["events"]["record"]["$get"], 200>> {
		const { url } = await this.eventUrl(scope, undefined, false, source, route);
		url.pathname += "/record";
		url.searchParams.set("seqNum", position);
		return (
			await this.authorizedFetch(
				url,
				{ headers: this.routeHeaders(route) },
				scope.swarmId ? "swarms:read" : "chats:read",
			)
		).json();
	}

	private async eventUrl(
		scope: EventScope,
		after?: SeqNum,
		stream = false,
		descriptor?: SourceDescriptor,
		route?: EventRouteCredential,
	) {
		const url = new URL(`${this.serverUrl}/api/events/v2${stream ? "/stream" : ""}`);
		const source = descriptor ?? (await this.eventSource(scope)).source;
		if (source.id !== (scope.chatId ?? scope.swarmId) || source.kind !== (scope.chatId ? "chat" : "swarm"))
			throw new CliError("Event source does not match this scope.", "source_generation_mismatch");
		url.searchParams.set("version", "2");
		url.searchParams.set("generation", source.generation);
		if (route) url.searchParams.set("routeId", route.id);
		if (scope.chatId) url.searchParams.set("chatId", scope.chatId);
		if (scope.swarmId) url.searchParams.set("swarmId", scope.swarmId);
		if (after !== undefined) url.searchParams.set("after", String(after));
		return { url, source };
	}
}

type JsonResponse = Pick<Response, "status" | "headers" | "text">;

async function throwResponse(response: JsonResponse): Promise<never> {
	const text = await response.text();
	let details: unknown;
	try {
		details = text ? JSON.parse(text) : undefined;
	} catch {
		details = text || undefined;
	}
	const body = details && typeof details === "object" ? (details as Record<string, unknown>) : undefined;
	const message =
		(typeof body?.message === "string" && body.message) ||
		(typeof body?.error === "string" && body.error) ||
		`HTTP ${response.status}`;
	const errorCode =
		(typeof body?.code === "string" && body.code) ||
		(typeof body?.error === "string" && /^[a-z][a-z0-9_]*$/.test(body.error) ? body.error : undefined);
	throw new CliError(
		message,
		errorCode ?? `http_${response.status}`,
		response.status,
		details,
		response.headers.get("x-request-id") ?? undefined,
		parseRetryAfter(response.headers.get("retry-after")),
	);
}

export function isTransientError(error: unknown): boolean {
	return (
		error instanceof TypeError ||
		(error instanceof CliError &&
			error.status !== undefined &&
			([408, 425, 429].includes(error.status) || error.status >= 500))
	);
}

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
	if (!value) return undefined;
	if (/^\d+$/.test(value)) return Number(value);
	const date = Date.parse(value);
	return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}
