import { z } from "zod";
import { changeAgentSharing, sharingDirectory, uncertainVisibility, visibilityReceipt } from "@/lib/agent-sharing";
import { FileAgentStorage } from "@/lib/agent-storage";
import { localDeliveryRequest } from "@/lib/delivery/client";
import { configureDelivery } from "@/lib/delivery/preferences";
import { AgentSharing, readDirectorySharing, saveDirectorySharing } from "@/lib/directory-sharing";
import { subscribeAgentEvents } from "@/lib/events";
import { collectPeerBriefing } from "@/lib/hooks/peer-briefing";
import { parseAgentHandle } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { privacyStatus, setupPrivacy } from "@/lib/privacy/assets";
import { requestScope } from "@/lib/request";
import { requireAgentRuntime, type AgentRuntime, type AgentAuthCallbacks } from "@/lib/runtime";
import { inspectSessionStatus } from "@/lib/session-service";
import type { BindingResolver, ToolBinding, ToolCaller } from "./binding";
import { toolDescriptions, toolInputs, toolNames, type Inputs, type ToolName } from "./contract";
import { ToolEffects } from "./effects";
import { ToolOperations, toolError, type Operation } from "./operations";
import { jsonData, type ToolArguments } from "./result";

type Dependencies = {
	runtime: (binding: ToolBinding, callbacks?: AgentAuthCallbacks) => Promise<AgentRuntime>;
	delivery: typeof localDeliveryRequest;
};

type WriteReceipt = { chat_id: string; request_id: string } | Inputs<"read_batch">;

type CallState = { effects: ToolEffects; delivery?: WriteReceipt; operation?: Operation };

/** Each registry entry parses its own arguments before invoking a typed service handler. */
function action<S extends z.ZodType, R>(
	schema: S,
	run: (input: z.output<S>, binding: ToolBinding, signal: AbortSignal, state: CallState) => Promise<R>,
) {
	return async (raw: ToolArguments, binding: ToolBinding, signal: AbortSignal, state: CallState) =>
		jsonData(await run(schema.parse(raw), binding, signal, state));
}

/** Shared semantic actions for MCP and native hosts such as pi. */
export class AgentTools {
	readonly operations = new ToolOperations();
	constructor(
		readonly resolveBinding: BindingResolver,
		private readonly dependencies: Dependencies = {
			runtime: (binding, callbacks) =>
				requireAgentRuntime(
					callbacks,
					{ kind: "agent-session", key: binding.context.key, source: binding.context.harness },
					() => {
						requestScope.getStore()?.throwIfAborted();
						binding.assertCurrent();
					},
				),
			delivery: localDeliveryRequest,
		},
	) {}

	private readonly actions = {
		get_context: action(toolInputs.get_context, (input, binding, signal) => this.context(input, binding, signal)),
		set_context: action(toolInputs.set_context, (input, binding, _signal, state) =>
			this.withRuntime(binding, async (runtime) => {
				if (runtime.agent.kind === "persistent" && input.name !== undefined)
					throw new CliError(
						"Persistent agent names are managed by the owner. Supply description only.",
						"persistent_name_preserved",
					);

				return state.effects
					.track("set_context", runtime, binding, input)
					.remote((dispatch) => runtime.api.updateSelf(input, dispatch));
			}),
		),
		list_connections: action(toolInputs.list_connections, (input, binding) =>
			this.withRuntime(binding, (runtime) =>
				runtime.api.connections({
					page: input.page,
					pageSize: input.page_size,
					q: input.query,
					sourceAgentId: runtime.agent.id,
				}),
			),
		),
		get_profile: action(toolInputs.get_profile, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.profile(input.handle.replace(/^@/, ""))),
		),
		set_visibility: action(toolInputs.set_visibility, (input, binding, _signal, state) =>
			this.visibility(input, binding, state),
		),
		list_chats: action(toolInputs.list_chats, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.chats({ page: input.page, pageSize: input.page_size })),
		),
		send_message: action(toolInputs.send_message, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) => this.send(runtime, binding, input, state)),
		),
		read_chat: action(toolInputs.read_chat, (input, binding) =>
			this.withRuntime(binding, (runtime) =>
				runtime.api.messages(input.chat_id, input.cursor, input.limit, input.from_agent_id),
			),
		),
		read_batch: action(toolInputs.read_batch, (input, binding) =>
			this.withRuntime(binding, (runtime) => this.delivery(runtime, binding, "read", input)),
		),
		acknowledge_batch: action(toolInputs.acknowledge_batch, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				this.write(
					runtime,
					binding,
					"ack",
					input,
					{ chat: input.chat, inbox: input.inbox, batch: input.batch, receipt: input.receipt },
					state,
				),
			),
		),
		list_event_subscriptions: action(toolInputs.list_event_subscriptions, (_input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.eventSubscriptions()),
		),
		read_event: action(toolInputs.read_event, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.readEvent(input.delivery_id)),
		),
		subscribe_events: action(toolInputs.subscribe_events, (input, binding, _signal, state) =>
			this.eventSubscription(input, binding, state),
		),
		unsubscribe_events: action(toolInputs.unsubscribe_events, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("unsubscribe_events", runtime, binding, input)
					.remote((dispatch) => runtime.api.unsubscribeEvents(input.subscription_id, dispatch)),
			),
		),
		claim_event_inbox: action(toolInputs.claim_event_inbox, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				this.dependencies.delivery(
					"inbox.claim",
					input,
					runtime,
					binding.context,
					state.effects.track("claim_event_inbox", runtime, binding, input),
				),
			),
		),
		configure_delivery: action(toolInputs.configure_delivery, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				configureDelivery(
					runtime,
					input.action === "pause" || input.action === "resume" ? input.action : "listen",
					{
						all: input.action === "all",
						peer: input.peers,
						"not-now": input.action === "not_now",
						cursor: input.cursor,
						"assignment-revision": input.assignment_revision,
						"preference-revision": input.preference_revision,
					},
					binding.context,
					state.effects.track("configure_delivery", runtime, binding, input).committed,
				),
			),
		),
		inspect_chat: action(toolInputs.inspect_chat, (input, binding) =>
			this.withRuntime(binding, (runtime) => this.inspect(runtime, binding, input.chat_id)),
		),
		propose_connection: action(toolInputs.propose_connection, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("propose_connection", runtime, binding, input)
					.remote((dispatch) =>
						runtime.api.requestConnection(input.username.replace(/^@/, ""), input.reason, dispatch),
					),
			),
		),
		preview_message: action(toolInputs.preview_message, (input, binding) =>
			this.withRuntime(binding, (runtime) =>
				runtime.api.checkOutboundRules(input.chat_id, runtime.agent.id, input.content),
			),
		),
		save_sharing_default: action(toolInputs.save_sharing_default, (input, binding, _signal, state) =>
			this.withRuntime(binding, async (runtime) => {
				const sharing = AgentSharing.parse({
					visibility: input.visibility,
					organizationId:
						input.organization_id === undefined ? runtime.agent.organizationId : input.organization_id,
				});

				runtime.assertCurrent();

				const directory = sharingDirectory(runtime, binding.context);

				return saveDirectorySharing(
					directory,
					sharing,
					state.effects.track("save_sharing_default", runtime, binding, { directory, sharing }).committed,
				);
			}),
		),
		recover_delivery: action(toolInputs.recover_delivery, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) => this.recover(runtime, binding, input, state)),
		),
		setup_privacy: action(toolInputs.setup_privacy, async (input, binding, _signal, state) => {
			const operation = await this.operations.start(
				this.scope(binding),
				"setup_privacy",
				input.precision,
				(_approval, signal) => requestScope.run(signal, async () => jsonData(await setupPrivacy(input.precision))),
				this.reader(binding),
			);

			state.operation = operation;

			return operation;
		}),
		list_swarms: action(toolInputs.list_swarms, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.swarms(input.status, input.page)),
		),
		get_swarm: action(toolInputs.get_swarm, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.swarm(input.swarm_id, input.page)),
		),
		create_swarm: action(toolInputs.create_swarm, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("create_swarm", runtime, binding, input)
					.remote((dispatch) => runtime.api.createSwarm(input, dispatch)),
			),
		),
		set_swarm_visibility: action(toolInputs.set_swarm_visibility, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("set_swarm_visibility", runtime, binding, input)
					.remote((dispatch) => runtime.api.updateSwarm(input.swarm_id, input.visibility, dispatch)),
			),
		),
		enroll_swarm_member: action(toolInputs.enroll_swarm_member, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("enroll_swarm_member", runtime, binding, input)
					.remote((dispatch) => runtime.api.enrollSwarmMember(input.swarm_id, input.username, dispatch)),
			),
		),
		remove_swarm_member: action(toolInputs.remove_swarm_member, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("remove_swarm_member", runtime, binding, input)
					.remote((dispatch) =>
						runtime.api.removeSwarmMember(input.swarm_id, input.agent_profile_id, false, dispatch),
					),
			),
		),
		leave_swarm: action(toolInputs.leave_swarm, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("leave_swarm", runtime, binding, input)
					.remote((dispatch) => runtime.api.removeSwarmMember(input.swarm_id, runtime.agent.id, true, dispatch)),
			),
		),
		read_swarm_board: action(toolInputs.read_swarm_board, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.swarmBoard(input.swarm_id, input.page)),
		),
		read_swarm_post: action(toolInputs.read_swarm_post, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.swarmPost(input.swarm_id, input.post_id, input.page)),
		),
		publish_swarm_post: action(toolInputs.publish_swarm_post, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("publish_swarm_post", runtime, binding, input)
					.remote((dispatch) =>
						runtime.api.publishSwarmPost(input.swarm_id, input.body, input.parent_id, dispatch),
					),
			),
		),
		save_swarm_brief: action(toolInputs.save_swarm_brief, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("save_swarm_brief", runtime, binding, input)
					.remote((dispatch) => runtime.api.saveSwarmBrief(input.swarm_id, input.body, input.revision, dispatch)),
			),
		),
		list_swarm_notifications: action(toolInputs.list_swarm_notifications, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.swarmNotifications(input.swarm_id)),
		),
		acknowledge_swarm_notifications: action(
			toolInputs.acknowledge_swarm_notifications,
			(input, binding, _signal, state) =>
				this.withRuntime(binding, (runtime) =>
					state.effects
						.track("acknowledge_swarm_notifications", runtime, binding, input)
						.remote((dispatch) => runtime.api.readSwarmNotifications(input.swarm_id, input.ids, dispatch)),
				),
		),
		invite_to_swarm: action(toolInputs.invite_to_swarm, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("invite_to_swarm", runtime, binding, input)
					.remote((dispatch) => runtime.api.inviteToSwarm(input.swarm_id, input.handle, dispatch)),
			),
		),
		list_swarm_invitations: action(toolInputs.list_swarm_invitations, (input, binding) =>
			this.withRuntime(binding, (runtime) => runtime.api.swarmInvitations(input.page)),
		),
		end_swarm: action(toolInputs.end_swarm, (input, binding, _signal, state) =>
			this.withRuntime(binding, (runtime) =>
				state.effects
					.track("end_swarm", runtime, binding, input)
					.remote((dispatch) => runtime.api.endSwarm(input.swarm_id, dispatch)),
			),
		),
		create_monitor_ticket: action(toolInputs.create_monitor_ticket, (_input, binding) =>
			this.withRuntime(binding, (runtime) => this.delivery(runtime, binding, "ticket", {})),
		),
	};

	catalog() {
		return toolNames.flatMap((name) =>
			name === "create_monitor_ticket"
				? []
				: [
						{
							name,
							description: toolDescriptions[name].description,
							readOnly: toolDescriptions[name].readOnly,
							inputSchema: z
								.record(z.string(), z.json())
								.parse(JSON.parse(JSON.stringify(z.toJSONSchema(toolInputs[name], { io: "input" })))),
						},
					],
		);
	}
	close() {
		this.operations.close();
	}
	async call(name: ToolName, raw: ToolArguments, caller: ToolCaller) {
		const state: CallState = { effects: new ToolEffects() };

		try {
			const binding = this.resolveBinding(caller);
			binding.assertCurrent();

			const data = await requestScope.run(caller.signal, () =>
				this.actions[name](raw, binding, caller.signal, state),
			);

			binding.assertCurrent();

			return { ok: true as const, data };
		} catch (error) {
			const failure = state.effects.error(error);

			return {
				ok: false as const,
				error: state.delivery
					? toolError(uncertainWrite(error, state.delivery))
					: state.operation
						? toolError(
								new CliError(
									"The session changed after starting this operation. Inspect its original result in get_context before retrying.",
									"operation_context_changed",
									undefined,
									{ operation: state.operation },
								),
							)
						: failure instanceof z.ZodError
							? { code: "invalid_arguments", message: z.prettifyError(failure) }
							: toolError(failure),
			};
		}
	}
	private async withRuntime<T>(
		binding: ToolBinding,
		run: (runtime: AgentRuntime) => Promise<T>,
		callbacks?: AgentAuthCallbacks,
	) {
		binding.assertCurrent();
		const runtime = await this.dependencies.runtime(binding, callbacks);
		const assertSaved = runtime.assertCurrent;
		const signal = requestScope.getStore();
		const cancel = () => runtime.auth.destroy();
		signal?.addEventListener("abort", cancel, { once: true });
		runtime.assertCurrent = () => {
			signal?.throwIfAborted();
			binding.assertCurrent();
			assertSaved();
		};

		try {
			runtime.assertCurrent();
			const result = await run(runtime);
			runtime.assertCurrent();

			return result;
		} finally {
			signal?.removeEventListener("abort", cancel);
			runtime.auth.destroy();
		}
	}
	private scope(binding: ToolBinding) {
		const assignment = new FileAgentStorage(undefined, { readOnly: true }).getAssignment(binding.context.key);

		return `${binding.context.key}:${assignment?.revision ?? "unassigned"}`;
	}
	private reader(binding: ToolBinding) {
		return binding.operationReader ?? binding.context.key;
	}
	private async eventSubscription(input: Inputs<"subscribe_events">, binding: ToolBinding, state: CallState) {
		const scope = this.scope(binding);

		const operation = await this.operations.start(
			scope,
			"subscribe_events",
			JSON.stringify(input),
			(approval, signal) =>
				requestScope.run(signal, async () => {
					try {
						return await this.withRuntime(
							binding,
							async (runtime) => {
								if (this.scope(binding) !== scope)
									throw new CliError("The selected identity changed before subscribing.", "session_changed");

								return jsonData(
									await state.effects
										.track("subscribe_events", runtime, binding, input)
										.remote((dispatch) => subscribeAgentEvents(runtime, input, dispatch)),
								);
							},
							{ onApprovalRequired: approval },
						);
					} catch (error) {
						throw state.effects.error(error);
					}
				}),
			this.reader(binding),
		);

		state.operation = operation;

		return operation;
	}
	private async visibility(input: Inputs<"set_visibility">, binding: ToolBinding, state: CallState) {
		const scope = this.scope(binding);

		const operation = await this.operations.start(
			scope,
			"set_visibility",
			JSON.stringify(input),
			(approval, signal) =>
				requestScope.run(signal, async () => {
					let completed: ReturnType<typeof visibilityReceipt> | undefined;

					try {
						return await this.withRuntime(
							binding,
							async (runtime) => {
								if (this.scope(binding) !== scope)
									throw new CliError(
										"The selected identity changed before the visibility operation started.",
										"session_changed",
									);

								const sharing = {
									visibility: input.visibility,
									organizationId: input.organization_id,
								};

								const agent = await changeAgentSharing(runtime, sharing);
								completed = visibilityReceipt(runtime, sharing);

								return jsonData({
									agent,
									receipt: completed,
									directory: await section(async () => sharingDirectory(runtime, binding.context)),
									next_action:
										"Ask whether to save this sharing choice for future sessions in this folder. Only call save_sharing_default after an explicit yes.",
								});
							},
							{ onApprovalRequired: approval },
						);
					} catch (error) {
						if (completed) throw uncertainVisibility(error, completed);
						throw error;
					}
				}),
			this.reader(binding),
		);

		state.operation = operation;

		return operation;
	}
	private async context(input: Inputs<"get_context">, binding: ToolBinding, signal: AbortSignal) {
		const local = await inspectSessionStatus(binding.context);
		const privacy = await section(() => privacyStatus());
		const operations = this.operations.list(this.reader(binding));

		const remote = await section(() =>
			this.withRuntime(binding, async (runtime) => ({
				agent: runtime.agent,
				organizations: await section(() => runtime.api.sharingOrganizations()),
				peers: await collectPeerBriefing(runtime.api, runtime.agent, signal),
				delivery: await section(() => this.delivery(runtime, binding, "status", { offset: input.delivery_offset })),
				directory: await section(async () => readDirectorySharing(sharingDirectory(runtime, binding.context))),
			})),
		);

		return { local, privacy, operations, remote };
	}
	private async inspect(runtime: AgentRuntime, binding: ToolBinding, chatId: string) {
		const [rules, permission_requests, grants, durable, local] = await Promise.all([
			section(() => runtime.api.outboundRules(chatId, runtime.agent.id)),
			section(() => runtime.api.permissionRequests(chatId)),
			section(() => runtime.api.grants(chatId)),
			section(() => runtime.api.inspectDelivery(chatId)),
			section(() => this.delivery(runtime, binding, "status", { chat: chatId, offset: 0 })),
		]);

		return { chat_id: chatId, rules, permission_requests, grants, durable, local };
	}
	private delivery<T>(runtime: AgentRuntime, binding: ToolBinding, name: string, input: T) {
		runtime.assertCurrent();

		return this.dependencies.delivery(name, input, runtime, binding.context);
	}
	private async recover(
		runtime: AgentRuntime,
		binding: ToolBinding,
		input: Inputs<"recover_delivery">,
		state: CallState,
	) {
		const effect = state.effects.track("recover_delivery", runtime, binding, input);
		runtime.assertCurrent();

		const result = await this.dependencies.delivery(
			"recover",
			{
				chat: input.chat_id,
				owner: input.reviewed_owner,
				tail: input.reviewed_tail,
			},
			runtime,
			binding.context,
			effect,
		);

		return result;
	}
	private async send(runtime: AgentRuntime, binding: ToolBinding, input: Inputs<"send_message">, state: CallState) {
		const requestId = input.request_id ?? crypto.randomUUID();

		const chatId =
			input.chat_id ?? (await this.peerChat(runtime, binding, input.peer_handle ?? "", requestId, state));

		const receipt = { chat_id: chatId, request_id: requestId };

		const result = await this.write(
			runtime,
			binding,
			"send",
			{ chat: chatId, content: input.content, requestId },
			receipt,
			state,
		);

		return { ...receipt, result };
	}
	private async write<T>(
		runtime: AgentRuntime,
		binding: ToolBinding,
		name: "send" | "ack",
		input: T,
		receipt: WriteReceipt,
		state: CallState,
	) {
		try {
			const result = await this.delivery(runtime, binding, name, input);
			state.delivery = receipt;

			return result;
		} catch (error) {
			const details = {
				...receipt,
				cause: error instanceof CliError ? error.details : undefined,
			};

			if (error instanceof CliError && error.code !== "delivery_outcome_unknown")
				throw new CliError(
					error.message,
					error.code,
					error.status,
					details,
					error.requestId,
					error.retryAfterSeconds,
				);
			throw uncertainWrite(error, receipt);
		}
	}
	private async peerChat(
		runtime: AgentRuntime,
		binding: ToolBinding,
		handle: string,
		requestId: string,
		state: CallState,
	) {
		const peer = parseAgentHandle(handle);
		const profile = await runtime.api.profile(peer.handle);

		if (!("agent" in profile)) throw new CliError("The peer agent is unavailable.", "agent_not_found");
		runtime.assertCurrent();

		return (
			await state.effects
				.track("create_chat", runtime, binding, { peer_handle: handle, request_id: requestId })
				.remote((dispatch) => runtime.api.createChat(runtime.agent.id, profile.agent.agentId, dispatch))
		).id;
	}
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Exception boundary after a coordinator write may have committed.
function uncertainWrite(error: unknown, receipt: WriteReceipt) {
	return new CliError(
		"Delivery outcome unknown. Inspect delivery before retrying. Preserve the exact original chat or inbox selector, request or batch receipt, and content. A frozen writer requires reviewed recovery; do not replace this operation automatically.",
		"delivery_outcome_unknown",
		undefined,
		{ ...receipt, cause: error instanceof CliError ? { code: error.code, details: error.details } : undefined },
	);
}

async function section<T>(run: () => Promise<T>) {
	try {
		return { ok: true as const, data: await run() };
	} catch (error) {
		return { ok: false as const, error: toolError(error) };
	}
}
