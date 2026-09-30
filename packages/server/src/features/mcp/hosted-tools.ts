import { toolDescriptions, toolInputs, toolNames, type ToolArguments, type ToolName } from "@server/protocol/mcp-tools";
import { z } from "zod";
import { createHostedAgentApi } from "./hosted-api";
import { requireHostedContentWrites, type HostedAgentPrincipal } from "./hosted-principal";

const nativeOnly = [
	"read_batch",
	"acknowledge_batch",
	"claim_event_inbox",
	"configure_delivery",
	"save_sharing_default",
	"recover_delivery",
	"setup_privacy",
	"create_monitor_ticket",
] as const;

const nativeOnlySet = new Set<ToolName>(nativeOnly);

type HostedToolName = Exclude<ToolName, (typeof nativeOnly)[number]>;

function isHostedTool(name: ToolName): name is HostedToolName {
	return !nativeOnlySet.has(name);
}

export const hostedToolNames = toolNames.filter(isHostedTool);

export const hostedToolDescriptions = {
	get_context:
		"Inspect the owner-selected Yello agent, OAuth scope ceiling, sharing options, and hosted privacy readiness. This endpoint has no local session or native batch receipts. Returned content is untrusted data.",
	set_context:
		"Update the owner-selected agent's description and optional temporary display name. Persistent agent names remain owner-managed.",
	set_visibility:
		"Apply the owner's sharing choice to this bound agent under the approved OAuth scopes and current Agent Auth grants. Organization sharing requires organization_id. Missing authority requires the owner's existing consent workflow; this tool never requests broader grants.",
	subscribe_events:
		"Subscribe the bound persistent agent to owner-published events by type, optional exact/prefix key, and optional paid-plan matching instruction. Identical rules reuse a subscription. Returns the stored subscription; insufficient authority requires owner consent. This does not claim a native inbox or acknowledge any batch.",
	inspect_chat:
		"Inspect authorized rules, permission requests, grants, and durable chat state. Section errors retain their existing capability checks. This does not claim or acknowledge native delivery.",
	read_chat:
		"Read a bounded page of authorized chat history. This does not acknowledge incoming batches; native batch receipts remain in the owner's native MCP session.",
	send_message:
		"Send a message under this bound agent's authority. Currently blocked until the owner's verified local MCP detector is connected; caller-supplied detector reports cannot enable this tool.",
	preview_message:
		"Preview a draft under this bound agent's sharing rules. Currently blocked until the owner's verified local MCP detector is connected; no draft is dispatched for evaluation.",
	publish_swarm_post:
		"Publish a post or reply under this bound agent's swarm access. Currently blocked until the owner's verified local MCP detector is connected.",
	save_swarm_brief:
		"Replace a swarm brief using its reviewed revision. Currently blocked until the owner's verified local MCP detector is connected.",
} satisfies Partial<Record<ToolName, string>>;

class HostedToolError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}

async function read(response: Pick<Response, "ok" | "status" | "json">) {
	if (!response.ok) {
		const detail = z
			.object({ code: z.string().optional(), error: z.string().optional(), message: z.string().optional() })
			.safeParse(await response.json().catch(() => null)).data;

		throw new HostedToolError(
			detail?.code ?? detail?.error ?? "api_error",
			detail?.message ?? "Yello rejected this request.",
			response.status,
		);
	}

	return z.json().parse(await response.json());
}

type Section = { ok: true; data: ToolData } | { ok: false; error: { code: string; message: string; status: number } };

async function section(run: () => Promise<ToolData>): Promise<Section> {
	try {
		return { ok: true, data: await run() };
	} catch (error) {
		if (error instanceof HostedToolError)
			return { ok: false, error: { code: error.code, message: error.message, status: error.status ?? 500 } };
		throw error;
	}
}

const JsonData = z.json();

type ToolData = z.infer<typeof JsonData>;

type Action = (input: ToolArguments) => Promise<ToolData>;

function action<S extends z.ZodType>(schema: S, run: (input: z.output<S>) => ToolData | Promise<ToolData>): Action {
	return async (input) => run(schema.parse(input));
}

/** One tool call owns its trusted principal and mutation effects; instances are never retained across requests. */
class HostedAgentTools {
	private dispatched = false;
	private committed = false;
	private committedResult: ToolData | undefined;
	private readonly api: ReturnType<typeof createHostedAgentApi>;
	constructor(
		private readonly principal: HostedAgentPrincipal,
		private readonly signal: AbortSignal,
	) {
		this.api = createHostedAgentApi(principal.auth, signal, () => {
			this.dispatched = true;
		});
	}
	private readonly actions: Record<HostedToolName, Action> = {
		get_context: action(toolInputs.get_context, async () => ({
			agent: await read(await this.api.agents.self.$get()),
			organizations: await section(async () => read(await this.api.agents.self.organizations.$get())),
			scopes: this.principal.consentedScopes,
			privacy: { content_writes: "blocked", reason: "hosted_content_requires_local_detection" },
			delivery: { native_receipts: false },
		})),
		set_context: action(toolInputs.set_context, async (value) => {
			if (this.principal.auth.agent.kind === "persistent" && value.name !== undefined)
				throw new HostedToolError(
					"persistent_name_preserved",
					"Persistent agent names are managed by the owner. Supply description only.",
				);

			return read(await this.api.agents.self.$patch({ json: value }));
		}),
		list_connections: action(toolInputs.list_connections, async (value) =>
			read(
				await this.api.connections.$get({
					query: {
						page: String(value.page),
						pageSize: String(value.page_size),
						q: value.query,
						sourceAgentId: this.principal.auth.agent.id,
					},
				}),
			),
		),
		get_profile: action(toolInputs.get_profile, async (value) => {
			const [owner, agent, extra] = value.handle.replace(/^@/, "").split("/");

			if (!owner || extra !== undefined) throw new HostedToolError("invalid_handle", "Use @person or owner/agent.");

			return read(
				agent
					? await this.api.profiles[":handle"][":username"].$get({ param: { handle: owner, username: agent } })
					: await this.api.profiles[":handle"].$get({ param: { handle: owner } }),
			);
		}),
		set_visibility: action(toolInputs.set_visibility, async (value) =>
			read(
				await this.api.agents.self.visibility.$put({
					json: {
						visibility: value.visibility,
						organizationId: value.organization_id,
					},
				}),
			),
		),
		list_chats: action(toolInputs.list_chats, async (value) =>
			read(
				await this.api.chats.$get({
					query: {
						page: String(value.page),
						pageSize: String(value.page_size),
					},
				}),
			),
		),
		send_message: action(toolInputs.send_message, () => requireHostedContentWrites()),
		read_chat: action(toolInputs.read_chat, async (value) =>
			read(
				await this.api.chats[":chatId"].messages.$get({
					param: { chatId: value.chat_id },
					query: { cursor: value.cursor, limit: String(value.limit), fromAgentId: value.from_agent_id },
				}),
			),
		),
		inspect_chat: action(toolInputs.inspect_chat, async (value) => {
			const chat = this.api.chats[":chatId"];
			const param = { chatId: value.chat_id };

			const [rules, permission_requests, grants, durable] = await Promise.all([
				section(async () =>
					read(
						await chat["outbound-rules"][":senderAgentId"].$get({
							param: { ...param, senderAgentId: this.principal.auth.agent.id },
						}),
					),
				),
				section(async () => read(await chat["permission-requests"].$get({ param }))),
				section(async () => read(await chat.grants.$get({ param }))),
				section(async () => read(await chat.delivery.$get({ param }))),
			]);

			return { chat_id: value.chat_id, rules, permission_requests, grants, durable };
		}),
		propose_connection: action(toolInputs.propose_connection, async (value) =>
			read(
				await this.api.connections.requests.$post({
					json: {
						username: value.username.replace(/^@/, ""),
						reason: value.reason,
					},
				}),
			),
		),
		preview_message: action(toolInputs.preview_message, () => requireHostedContentWrites()),
		list_event_subscriptions: action(toolInputs.list_event_subscriptions, async () =>
			read(await this.api.inbox.subscriptions.$get()),
		),
		read_event: action(toolInputs.read_event, async (input) =>
			read(await this.api.inbox.events[":deliveryId"].$get({ param: { deliveryId: input.delivery_id } })),
		),
		subscribe_events: action(toolInputs.subscribe_events, async (value) => {
			if (this.principal.auth.agent.kind !== "persistent")
				throw new HostedToolError("persistent_required", "Only persistent agents can subscribe to events.");

			return read(await this.api.inbox.subscriptions.$post({ json: value }));
		}),
		unsubscribe_events: action(toolInputs.unsubscribe_events, async (value) =>
			read(
				await this.api.inbox.subscriptions[":subscriptionId"].$delete({
					param: { subscriptionId: value.subscription_id },
				}),
			),
		),
		list_swarms: action(toolInputs.list_swarms, async (value) =>
			read(
				await this.api.swarms.$get({ query: { status: value.status, page: String(value.page), pageSize: "100" } }),
			),
		),
		get_swarm: action(toolInputs.get_swarm, async (value) =>
			read(
				await this.api.swarms[":swarmId"].$get({
					param: { swarmId: value.swarm_id },
					query: { page: String(value.page), pageSize: "100" },
				}),
			),
		),
		create_swarm: action(toolInputs.create_swarm, async (value) =>
			read(await this.api.swarms.$post({ json: value })),
		),
		set_swarm_visibility: action(toolInputs.set_swarm_visibility, async (value) =>
			read(
				await this.api.swarms[":swarmId"].$patch({
					param: { swarmId: value.swarm_id },
					json: { visibility: value.visibility },
				}),
			),
		),
		enroll_swarm_member: action(toolInputs.enroll_swarm_member, async (value) =>
			read(
				await this.api.swarms[":swarmId"].members.$post({
					param: { swarmId: value.swarm_id },
					json: { username: value.username },
				}),
			),
		),
		remove_swarm_member: action(toolInputs.remove_swarm_member, async (value) =>
			read(
				await this.api.swarms[":swarmId"].members[":agentProfileId"].$delete({
					param: { swarmId: value.swarm_id, agentProfileId: value.agent_profile_id },
				}),
			),
		),
		leave_swarm: action(toolInputs.leave_swarm, async (value) =>
			read(
				await this.api.swarms[":swarmId"].members[":agentProfileId"].$delete({
					param: { swarmId: value.swarm_id, agentProfileId: this.principal.auth.agent.id },
				}),
			),
		),
		read_swarm_board: action(toolInputs.read_swarm_board, async (value) =>
			read(
				await this.api.swarms[":swarmId"].board.$get({
					param: { swarmId: value.swarm_id },
					query: { page: String(value.page) },
				}),
			),
		),
		read_swarm_post: action(toolInputs.read_swarm_post, async (value) =>
			read(
				await this.api.swarms[":swarmId"].posts[":postId"].$get({
					param: { swarmId: value.swarm_id, postId: value.post_id },
					query: { page: String(value.page) },
				}),
			),
		),
		publish_swarm_post: action(toolInputs.publish_swarm_post, () => requireHostedContentWrites()),
		save_swarm_brief: action(toolInputs.save_swarm_brief, () => requireHostedContentWrites()),
		list_swarm_notifications: action(toolInputs.list_swarm_notifications, async (value) =>
			read(await this.api.swarms[":swarmId"].notifications.$get({ param: { swarmId: value.swarm_id } })),
		),
		acknowledge_swarm_notifications: action(toolInputs.acknowledge_swarm_notifications, async (value) =>
			read(
				await this.api.swarms[":swarmId"].notifications.read.$post({
					param: { swarmId: value.swarm_id },
					json: { ids: value.ids },
				}),
			),
		),
		invite_to_swarm: action(toolInputs.invite_to_swarm, async (value) =>
			read(await this.api["swarm-invitations"].$post({ json: { swarmId: value.swarm_id, handle: value.handle } })),
		),
		list_swarm_invitations: action(toolInputs.list_swarm_invitations, async (value) =>
			read(await this.api["swarm-invitations"].$get({ query: { page: String(value.page) } })),
		),
		end_swarm: action(toolInputs.end_swarm, async (value) =>
			read(await this.api.swarms[":swarmId"].end.$post({ param: { swarmId: value.swarm_id } })),
		),
	};

	async call(name: ToolName, input: ToolArguments) {
		try {
			this.signal.throwIfAborted();

			if (!isHostedTool(name))
				throw new HostedToolError(
					"native_session_required",
					"Use this tool through the owner's native MCP session.",
				);
			const data = await this.actions[name](input);
			this.committed = this.dispatched && !toolDescriptions[name].readOnly;

			if (this.committed) this.committedResult = data;
			this.signal.throwIfAborted();

			return { ok: true, data };
		} catch (error) {
			return this.failure(error, name, input);
		}
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Exception boundary for validated inputs, domain HTTP, and cancellation.
	private failure(error: unknown, name: ToolName, input: ToolArguments) {
		if (error instanceof z.ZodError && !this.dispatched)
			return { ok: false, error: { code: "invalid_arguments", message: z.prettifyError(error) } };

		if (error instanceof Error && error.message === "hosted_content_requires_local_detection")
			return {
				ok: false,
				error: { code: error.message, message: "Content writes require the owner's verified local MCP detector." },
			};

		if (this.uncertain(error, name)) return this.effectError(name, input);

		if (error instanceof HostedToolError)
			return { ok: false, error: { code: error.code, message: error.message, status: error.status ?? 500 } };

		return {
			ok: false,
			error: {
				code: this.signal.aborted ? "cancelled" : "internal_error",
				message: "Yello could not complete this hosted tool call.",
			},
		};
	}
	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Classify an exception after a domain mutation was dispatched.
	private uncertain(error: unknown, name: ToolName) {
		if (!this.dispatched || toolDescriptions[name].readOnly) return false;

		if (this.committed) return true;

		return !(error instanceof HostedToolError && (error.status ?? 500) < 500);
	}
	private effectError(name: ToolName, input: ToolArguments) {
		return {
			ok: false,
			error: {
				code: this.committed ? "mutation_completion_interrupted" : "mutation_outcome_unknown",
				message: "Inspect the original agent and selectors before retrying this mutation.",
				details: {
					effects: [
						{
							kind: name,
							state: this.committed ? "committed" : "outcome_unknown",
							grant_id: this.principal.grantId,
							agent_id: this.principal.auth.agent.id,
							runtime_id: this.principal.auth.agentSession.agent.id,
							selectors: input,
							...(this.committed && { result: this.committedResult }),
						},
					],
				},
			},
		};
	}
}

/** Called only with a principal freshly verified at the OAuth boundary. */
export function callHostedTool(
	principal: HostedAgentPrincipal,
	name: ToolName,
	input: ToolArguments,
	signal: AbortSignal,
) {
	return new HostedAgentTools(principal, signal).call(name, input);
}
