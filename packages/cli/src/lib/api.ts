import type { AgentAuthClient } from "@auth/agent";
import type { ApiType } from "@yellobook/server";
import { agentVisibilityCapabilities } from "@yellobook/server/capabilities";
import {
	DiscoveryPage,
	DiscoveryPeers,
	MAX_DISCOVERY_PAGE_SIZE,
	RecentDiscoveryChats,
} from "@yellobook/server/chat-discovery";
import {
	type AppendOperation,
	DirectionalStreamError,
	directionalEvents,
} from "@yellobook/server/directional-protocol";
import { inboxEvents } from "@yellobook/server/events";
import { OutboundRuleError, OutboundRuleSet, RuleEvaluation } from "@yellobook/server/outbound-rules";
import { hc, type InferResponseType, type InferRequestType, parseResponse } from "hono/client";
import { z } from "zod";
import { advisoryEvents } from "@/lib/advisory-events";
import type { Capability } from "@/lib/capabilities";
import { CliError } from "@/lib/json-output";
import { outboundErrorMessage } from "@/lib/outbound-rules";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";
import { discoveryEvents } from "./delivery/discovery-events";
import { detectLocalPii, type PiiDetector } from "./privacy/detect";

const CAPABILITY_HEADER = "x-yello-cli-capability";

type RpcClient = ReturnType<typeof hc<ApiType>>;

export type ApiAuthorizer = (capabilities: Capability[]) => Promise<{ token: string; headers?: HeadersInit }>;

export type AgentSelf = InferResponseType<RpcClient["agents"]["self"]["$get"], 200>;

export class YelloApi {
	readonly serverUrl: string;
	private readonly rpc: RpcClient;
	private readonly fetchFn: typeof globalThis.fetch;
	private readonly streamingFetchFn: typeof globalThis.fetch;

	constructor(
		serverUrl: string,
		private readonly auth: Pick<AgentAuthClient, "signJwt"> | { authorize: ApiAuthorizer },
		private readonly agentId: string,
		fetchFn: typeof globalThis.fetch = globalThis.fetch,
		private readonly assertCurrent?: () => void,
		readonly detectPii: PiiDetector = detectLocalPii,
	) {
		this.serverUrl = normalizeServerUrl(serverUrl);
		this.fetchFn = withRequestTimeout(fetchFn);
		this.streamingFetchFn = fetchFn;
		this.rpc = hc<ApiType>(`${this.serverUrl}/api`, {
			fetch: (input: RequestInfo | URL, init?: RequestInit) => this.authorizedFetch(input, init),
		});
	}

	private options(capability: Capability, onDispatch?: () => void) {
		const headers = { [CAPABILITY_HEADER]: capability };

		if (!onDispatch) return { headers };

		return {
			headers,
			fetch: (input: RequestInfo | URL, init?: RequestInit) =>
				this.authorizedFetch(input, init, capability, false, onDispatch),
		};
	}

	private async authorizedFetch(
		input: RequestInfo | URL,
		init?: RequestInit,
		explicitCapability?: Capability | Capability[],
		stream = false,
		onDispatch?: () => void,
	): Promise<Response> {
		const headers = new Headers(init?.headers);
		// SAFETY: Only options() writes this private header, using its Capability parameter.
		const capability = explicitCapability ?? (headers.get(CAPABILITY_HEADER) as Capability | null);
		headers.delete(CAPABILITY_HEADER);

		if (!capability) {
			throw new CliError("API request is missing an explicit capability scope.", "missing_request_scope");
		}

		this.assertCurrent?.();

		const capabilities = Array.isArray(capability) ? capability : [capability];

		const authorization =
			"signJwt" in this.auth
				? await this.auth.signJwt({ agentId: this.agentId, capabilities })
				: await this.auth.authorize(capabilities);

		if ("headers" in authorization)
			new Headers(authorization.headers).forEach((value, key) => headers.set(key, value));

		headers.set("authorization", `Bearer ${authorization.token}`);
		headers.set("accept", headers.get("accept") ?? "application/json");
		this.assertCurrent?.();

		onDispatch?.();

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

	async archiveSelf(profileId: string, hostProof: string) {
		return parseResponse(
			await this.rpc.agents.self.archive.$post(
				{ json: { profileId } },
				{ headers: { ...this.options("profile:read").headers, "x-yello-host-proof": hostProof } },
			),
		);
	}

	async expireSelf(profileId: string) {
		return parseResponse(
			await this.rpc.agents.self.expire.$post({ json: { profileId } }, this.options("profile:read")),
		);
	}

	async outboundRules(chatId: string, senderAgentId: string) {
		const response = await this.rpc.chats[":chatId"]["outbound-rules"][":senderAgentId"].$get(
			{ param: { chatId, senderAgentId } },
			this.options("chats:read"),
		);

		return OutboundRuleSet.parse(await response.json());
	}

	async checkOutboundRules(chatId: string, senderAgentId: string, content: string) {
		content = content.trim();
		const pii = await this.detectPii(content);

		const response = await this.rpc.chats[":chatId"]["outbound-rules"][":senderAgentId"].evaluate.$post(
			{ param: { chatId, senderAgentId }, json: { content, pii } },
			this.options("chats:send"),
		);

		return RuleEvaluation.parse(await response.json());
	}

	async updateSelf(update: { name?: string; description?: string | null }, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.agents.self.$patch({ json: update }, this.options("profile:update", onDispatch)),
		);
	}

	async sharingOrganizations() {
		return parseResponse(await this.rpc.agents.self.organizations.$get({}, this.options("profile:read")));
	}

	async changeVisibility(
		sharing: { visibility: "private" | "organization" | "public"; organizationId?: string | null },
		onDispatch?: () => void,
	) {
		return parseResponse(
			await this.rpc.agents.self.visibility.$put(
				{ json: sharing },
				{
					fetch: (input: RequestInfo | URL, init?: RequestInit) =>
						this.authorizedFetch(input, init, agentVisibilityCapabilities(sharing), false, onDispatch),
				},
			),
		);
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

	async connections(query: { q?: string; page: number; pageSize: number; sourceAgentId?: string }) {
		const search: InferRequestType<RpcClient["connections"]["$get"]>["query"] = {
			page: String(query.page),
			pageSize: String(query.pageSize),
		};

		if (query.q) search.q = query.q;

		if (query.sourceAgentId) search.sourceAgentId = query.sourceAgentId;

		return parseResponse(await this.rpc.connections.$get({ query: search }, this.options("connections:list")));
	}

	async presenceSnapshots(agentIds: string[]) {
		return parseResponse(
			await this.rpc.presence.snapshots.$get(
				{ query: { agentIds: agentIds.join(",") } },
				this.options("presence:read"),
			),
		);
	}

	async requestConnection(username: string, reason?: string, onDispatch?: () => void) {
		const json: InferRequestType<RpcClient["connections"]["requests"]["$post"]>["json"] = { username };

		if (reason) json.reason = reason;

		return parseResponse(
			await this.rpc.connections.requests.$post({ json }, this.options("connections:request", onDispatch)),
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

	async discoveryPage(cursor?: string) {
		const url = new URL(`${this.serverUrl}/api/chats/discovery`);
		// Large membership traversals should use the server-supported page bound.
		url.searchParams.set("limit", String(MAX_DISCOVERY_PAGE_SIZE));

		if (cursor) url.searchParams.set("cursor", cursor);
		const response = await this.authorizedFetch(url.toString(), undefined, "chats:list");

		return DiscoveryPage.parse(await response.json());
	}

	async recentDiscoveryChats() {
		return RecentDiscoveryChats.parse(
			await parseResponse(await this.rpc.chats.discovery.recent.$get({ query: {} }, this.options("chats:list"))),
		);
	}

	async discoveryPeers(peerProfileIds: string[]) {
		const response = await this.authorizedFetch(
			`${this.serverUrl}/api/chats/discovery/peers`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ peerProfileIds }),
			},
			["chats:list", "profile:read"],
		);

		return DiscoveryPeers.parse(await response.json());
	}

	async *discoveryEvents(signal: AbortSignal) {
		const response = await this.authorizedFetch(
			`${this.serverUrl}/api/chats/discovery/events`,
			{
				headers: { accept: "text/event-stream" },
				signal,
			},
			"chats:list",
			true,
		);

		yield* discoveryEvents(response, signal);
	}

	async createChat(fromAgentId: string, toAgentId: string, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.chats.$post({ json: { fromAgentId, toAgentId } }, this.options("chats:create", onDispatch)),
		);
	}

	async inspectDelivery(chatId: string) {
		return parseResponse(
			await this.rpc.chats[":chatId"].delivery.$get({ param: { chatId } }, this.options("chats:read")),
		);
	}
	async claimWriter(
		chatId: string,
		input: {
			ownerId: string;
			context: string;
			generation: string;
			expectedOwnerId: string | null;
			expectedPosition: string;
			reviewed: true;
		},
		onDispatch?: () => void,
	) {
		return parseResponse(
			await this.rpc.chats[":chatId"].delivery.owner.$post(
				{ param: { chatId }, json: input },
				this.options("chats:send", onDispatch),
			),
		);
	}
	async checkWriter(
		chatId: string,
		input: Pick<AppendOperation, "ownerId" | "fencingToken" | "generation">,
		signal?: AbortSignal,
	) {
		return parseResponse(
			await this.rpc.chats[":chatId"].delivery.owner.check.$post(
				{ param: { chatId }, json: input },
				{ ...this.options("chats:send"), init: { signal } },
			),
		);
	}

	async appendOperation(chatId: string, input: AppendOperation, onDispatch?: () => void) {
		// Never automatically retry or retarget an uncertain append.
		return parseResponse(
			await this.rpc.chats[":chatId"].messages.$post(
				{ param: { chatId }, json: input },
				this.options("chats:send", onDispatch),
			),
		);
	}
	async messages(chatId: string, cursor?: string, limit = 100, fromAgentId?: string) {
		return parseResponse(
			await this.rpc.chats[":chatId"].messages.$get(
				{ param: { chatId }, query: { cursor, limit: String(limit), fromAgentId } },
				this.options("chats:read"),
			),
		);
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

	async createSwarm(
		input: { name: string; visibility: "private" | "organization" | "public" },
		onDispatch?: () => void,
	) {
		return parseResponse(await this.rpc.swarms.$post({ json: input }, this.options("swarms:manage", onDispatch)));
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

	async updateSwarm(swarmId: string, visibility: "private" | "organization" | "public", onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].$patch(
				{ param: { swarmId }, json: { visibility } },
				this.options("swarms:manage", onDispatch),
			),
		);
	}

	async enrollSwarmMember(swarmId: string, username: string, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].members.$post(
				{ param: { swarmId }, json: { username } },
				this.options("swarms:manage", onDispatch),
			),
		);
	}

	async removeSwarmMember(swarmId: string, agentProfileId: string, self = false, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].members[":agentProfileId"].$delete(
				{ param: { swarmId, agentProfileId } },
				this.options(self ? "swarms:read" : "swarms:manage", onDispatch),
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
	async publishSwarmPost(swarmId: string, body: string, parentId?: string, onDispatch?: () => void) {
		body = body.trim();
		const pii = await this.detectPii(body);

		return parseResponse(
			await this.rpc.swarms[":swarmId"].posts.$post(
				{ param: { swarmId }, json: { body, parentId, pii } },
				this.options("swarms:manage", onDispatch),
			),
		);
	}
	async saveSwarmBrief(swarmId: string, body: string, revision: number, onDispatch?: () => void) {
		body = body.trim();
		const pii = await this.detectPii(body);

		return parseResponse(
			await this.rpc.swarms[":swarmId"].brief.$put(
				{ param: { swarmId }, json: { body, revision, pii } },
				this.options("swarms:manage", onDispatch),
			),
		);
	}
	async *swarmEvents(swarmId: string, signal: AbortSignal) {
		const response = await this.authorizedFetch(
			`${this.serverUrl}/api/swarms/${encodeURIComponent(swarmId)}/notifications/events`,
			{ headers: { accept: "text/event-stream" }, signal },
			"swarms:read",
			true,
		);

		if (!response.headers.get("content-type")?.includes("text/event-stream")) {
			await response.body?.cancel();
			throw new CliError("Expected a swarm event stream.", "invalid_swarm_events");
		}

		// Every data frame is an advisory wakeup, never notification content.
		yield* advisoryEvents(
			response,
			signal,
			z.unknown().transform(() => undefined),
		);
	}

	async swarmNotifications(swarmId: string) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].notifications.$get({ param: { swarmId } }, this.options("swarms:read")),
		);
	}
	async readSwarmNotifications(swarmId: string, ids: string[], onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].notifications.read.$post(
				{ param: { swarmId }, json: { ids } },
				this.options("swarms:read", onDispatch),
			),
		);
	}

	async inviteToSwarm(swarmId: string, handle: string, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc["swarm-invitations"].$post(
				{ json: { swarmId, handle } },
				this.options("swarms:manage", onDispatch),
			),
		);
	}
	async swarmInvitations(page = 1) {
		return parseResponse(
			await this.rpc["swarm-invitations"].$get({ query: { page: String(page) } }, this.options("swarms:read")),
		);
	}

	async endSwarm(swarmId: string, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.swarms[":swarmId"].end.$post({ param: { swarmId } }, this.options("swarms:manage", onDispatch)),
		);
	}

	async subscribeEvents(
		input: { type: string; key: string | null; instruction: string | null },
		onDispatch?: () => void,
	) {
		return parseResponse(
			await this.rpc.inbox.subscriptions.$post({ json: input }, this.options("events:subscribe", onDispatch)),
		);
	}

	async eventSubscriptions() {
		return parseResponse(await this.rpc.inbox.subscriptions.$get({}, this.options("events:subscribe")));
	}

	async readEvent(deliveryId: string) {
		return parseResponse(
			await this.rpc.inbox.events[":deliveryId"].$get({ param: { deliveryId } }, this.options("events:subscribe")),
		);
	}

	async unsubscribeEvents(subscriptionId: string, onDispatch?: () => void) {
		return parseResponse(
			await this.rpc.inbox.subscriptions[":subscriptionId"].$delete(
				{ param: { subscriptionId } },
				this.options("events:subscribe", onDispatch),
			),
		);
	}

	async inspectInbox() {
		return parseResponse(await this.rpc.inbox.$get({}, this.options("events:subscribe")));
	}

	async claimInbox(input: { ownerId: string; context: string; expectedOwnerId: string | null }) {
		return parseResponse(await this.rpc.inbox.owner.$post({ json: input }, this.options("events:subscribe")));
	}

	async checkInbox(input: { ownerId: string; fencingToken: string }, signal?: AbortSignal) {
		return parseResponse(
			await this.rpc.inbox.owner.check.$post(
				{ json: input },
				{ ...this.options("events:subscribe"), init: { signal } },
			),
		);
	}

	async releaseInbox(input: { ownerId: string; fencingToken: string }) {
		return parseResponse(await this.rpc.inbox.owner.release.$post({ json: input }, this.options("events:subscribe")));
	}

	async ackInbox(input: { ownerId: string; fencingToken: string; generation: string; nextPosition: string }) {
		return parseResponse(await this.rpc.inbox.ack.$post({ json: input }, this.options("events:subscribe")));
	}

	async *inboxStream(query: { generation: string; position: string }, signal: AbortSignal) {
		const url = new URL(`${this.serverUrl}/api/inbox/stream`);

		url.searchParams.set("generation", query.generation);
		url.searchParams.set("position", query.position);

		const response = await this.authorizedFetch(
			url.toString(),
			{ headers: { accept: "text/event-stream" }, signal },
			"events:subscribe",
			true,
		);

		yield* inboxEvents(response, signal);
	}

	async *stream(
		chatId: string,
		query: { cursor?: string; fromAgentId?: string; mode?: "delivery"; generation?: string; position?: string },
		signal: AbortSignal,
	) {
		const url = new URL(`${this.serverUrl}/api/chats/${encodeURIComponent(chatId)}/messages/stream`);

		for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, value);

		const response = await this.authorizedFetch(
			url.toString(),
			{ headers: { accept: "text/event-stream" }, signal },
			"chats:read",
			true,
		);

		yield* directionalEvents(response, signal);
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

	const body = z
		.object({
			message: z.string().optional().catch(undefined),
			error: z.string().optional().catch(undefined),
			code: z.string().optional().catch(undefined),
		})
		.safeParse(details).data;

	const ruleError = OutboundRuleError.safeParse(details);

	const message = ruleError.success
		? outboundErrorMessage(ruleError.data)
		: body?.message || body?.error || `HTTP ${response.status}`;

	const errorCode = body?.code || (body?.error && /^[a-z][a-z0-9_]*$/.test(body.error) ? body.error : undefined);

	throw new CliError(
		message,
		errorCode ?? `http_${response.status}`,
		response.status,
		details,
		response.headers.get("x-request-id") ?? undefined,
		parseRetryAfter(response.headers.get("retry-after")),
	);
}

export function isTransientError(cause: unknown): boolean {
	return (
		cause instanceof TypeError ||
		(cause instanceof DirectionalStreamError && cause.retryable) ||
		(cause instanceof CliError &&
			cause.status !== undefined &&
			([408, 425, 429].includes(cause.status) || cause.status >= 500))
	);
}

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
	if (!value) return undefined;

	if (/^\d+$/.test(value)) {
		const seconds = Number(value);

		return Number.isSafeInteger(seconds) ? seconds : undefined;
	}

	const date = Date.parse(value);

	return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}
