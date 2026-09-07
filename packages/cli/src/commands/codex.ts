import { SeqNumSchema, sameSource } from "@yellobook/server/streams";
import { define } from "gunshi";
import { sessionStart } from "@/commands/codex-session";
import { defineGroup } from "@/commands/group";
import { resolveSwarm } from "@/commands/swarm";
import { runWakeupBridge } from "@/lib/codex/bridge";
import { CodexClient, codexSocket } from "@/lib/codex/client";
import { bindingName, type WakeupBinding, WakeupStore } from "@/lib/codex/store";
import type { EventScope } from "@/lib/events";
import { terminalSafeText } from "@/lib/format";
import { selectAgent, selectedAgentHandle } from "@/lib/identity";
import { CliError, event, prettyArg, printLine, printSuccess } from "@/lib/json-output";
import { recoveryCommand } from "@/lib/recovery-command";
import { type AgentRuntime, runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { bindRemoteRoute, ensureRemoteRoute, prepareRouteEnable, saveApprovedRoute } from "@/lib/service/remote";

const nameArg = {
	type: "positional",
	required: true,
	description: "Saved connection name, such as launch-review",
} as const;
const allowArg = {
	type: "boolean",
	default: false,
	description: "Confirm the user's permission for automatic Codex turns and usage",
} as const;

export function wakeupConsent(
	config: Pick<WakeupBinding, "taskTitle" | "agentName" | "handle" | "scopeTitle" | "harness">,
) {
	if (config.harness === "claude")
		return `Allow queued Yello events from “${terminalSafeText(config.scopeTitle)}” for ${terminalSafeText(config.handle)} in “${terminalSafeText(config.taskTitle)}”? Delivery occurs at the next hook and does not authorize external actions.`;
	return `Let Yello resume “${terminalSafeText(config.taskTitle)}”? New updates in “${terminalSafeText(config.scopeTitle)}” can resume this task as ${terminalSafeText(config.agentName)} (${terminalSafeText(config.handle)}), even while you are away. This uses your Codex allowance. Wakeup permission does not authorize sending messages or other external actions; those still follow your instructions and existing approvals.`;
}

function output(command: string, data: unknown, pretty: boolean, message: string) {
	if (pretty) console.log(terminalSafeText(message));
	else printSuccess(command, data);
}

export function parseReplayPosition(value: string) {
	const parsed = SeqNumSchema.safeParse(value);
	if (!parsed.success) throw new CliError("Use an exact non-negative decimal source position.", "invalid_arguments");
	return parsed.data;
}

export async function resolveScope(
	runtime: AgentRuntime,
	chatId?: string,
	swarmName?: string,
): Promise<{ scope: EventScope; title: string }> {
	if (Boolean(chatId) === Boolean(swarmName))
		throw new CliError("Choose one --chat or --swarm to watch.", "invalid_arguments");
	if (swarmName) {
		const result = await resolveSwarm(runtime, swarmName);
		return { scope: { swarmId: result.swarm.id }, title: result.swarm.name };
	}
	if (!chatId || !/^[a-f0-9-]{36}$/i.test(chatId))
		throw new CliError("Use a chat ID returned by yello chats list.", "invalid_arguments");
	for (let page = 1; ; page++) {
		const result = await runtime.api.chats({ page, pageSize: 100 });
		const chat = result.data.find((row) => row.id === chatId);
		if (chat) {
			const peer = chat.agentAId === runtime.agent.id ? chat.agentB : chat.agentA;
			return { scope: { chatId: chat.id }, title: `Chat with ${peer.name} (${peer.username})` };
		}
		if (!result.pagination.hasMore) break;
	}
	throw new CliError("Chat not found in this agent's available conversations.", "chat_not_found");
}

const connect = define({
	name: "connect",
	description: "Preview or authorize a named Yello-to-Codex wakeup connection",
	args: {
		name: nameArg,
		thread: { type: "string", description: "Existing Codex task ID (defaults to the current Codex task)" },
		socket: { type: "string", description: "Absolute path to the existing app-server control socket" },
		chat: { type: "string", description: "Watch incoming messages in this chat" },
		swarm: { type: "string", description: "Watch this swarm's posts, replies, and brief" },
		from: {
			type: "string",
			description: "Explicit source next position to replay; otherwise capture the approval-time tail",
		},
		"allow-wakeups": allowArg,
		pretty: prettyArg,
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const name = bindingName(values.name);
			const threadId = values.thread ?? process.env.CODEX_THREAD_ID;
			if (!threadId || !/^[a-zA-Z0-9_-]{1,128}$/.test(threadId))
				throw new CliError(
					"Choose an existing Codex task with --thread, or run this command inside that task.",
					"invalid_arguments",
				);
			const socket = codexSocket(values.socket);
			const scope = await resolveScope(runtime, values.chat, values.swarm);
			const snapshot = await runtime.api.eventSource(scope.scope);
			const client = new CodexClient(socket);
			try {
				await client.initialize();
				await client.assertNotArchived(threadId);
				const task = await client.readTask(threadId);
				const config: WakeupBinding = {
					version: 2,
					source: snapshot.source,
					name,
					serverUrl: runtime.serverUrl,
					agentId: runtime.agent.id,
					authAgentId: runtime.authAgentId,
					handle: runtime.agent.handle,
					agentName: runtime.agent.name,
					threadId,
					taskTitle: task.name || "Untitled Codex task",
					cwd: task.cwd,
					socket,
					scope: scope.scope,
					scopeTitle: scope.title,
					enabled: true,
					approvedAt: new Date().toISOString(),
				};
				const consent = wakeupConsent(config);
				if (!values["allow-wakeups"]) {
					const args = connectApprovalArgs(config, values.from);
					output(
						"codex.connect",
						{
							approvalRequired: true,
							message: consent,
							taskTitle: config.taskTitle,
							cwd: config.cwd,
							agent: config.handle,
							scopeTitle: config.scopeTitle,
							approveCommand: recoveryCommand(args, runtime.serverUrl),
						},
						values.pretty,
						consent,
					);
					return;
				}
				const store = new WakeupStore();
				try {
					await saveApprovedRoute(
						store,
						config,
						values.from === undefined ? undefined : parseReplayPosition(values.from),
						runtime,
					);
				} finally {
					store.close();
				}
				output(
					"codex.connect",
					{
						connection: name,
						taskTitle: config.taskTitle,
						agent: config.handle,
						scopeTitle: config.scopeTitle,
						enabled: true,
						runCommand: recoveryCommand(["codex", "run", name], runtime.serverUrl),
					},
					values.pretty,
					`Connected “${config.scopeTitle}” to “${config.taskTitle}” as ${config.agentName}. Run yello codex run ${name} to listen. ${values.from === undefined ? "Earlier events will not wake this task." : `Replay starts at source position ${values.from}.`}`,
				);
			} finally {
				client.close();
			}
		}),
});

export async function withBindingRuntime<T>(
	config: Pick<WakeupBinding, "handle" | "serverUrl">,
	operation: (runtime: AgentRuntime) => Promise<T>,
) {
	const selected = selectedAgentHandle();
	if (selected && selected.handle !== config.handle)
		throw new CliError("The selected identity differs from this saved connection.", "identity_mismatch");
	const server = process.env.YELLO_SERVER_URL;
	process.env.YELLO_SERVER_URL = config.serverUrl;
	selectAgent(config.handle);
	try {
		return await withAgentRuntime(operation);
	} finally {
		selectAgent(selected?.handle);
		if (server === undefined) delete process.env.YELLO_SERVER_URL;
		else process.env.YELLO_SERVER_URL = server;
	}
}

const run = define({
	name: "run",
	description: "Run the authorized wakeup bridge in the foreground; Ctrl+C stops listening",
	args: { name: nameArg, pretty: prettyArg },
	run: async ({ values }) => {
		const store = new WakeupStore();
		const controller = new AbortController();
		const stop = () => controller.abort();
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
		try {
			const { config } = store.get(values.name);
			if (config.harness === "claude")
				throw new CliError("Use yello service start for Claude routes.", "invalid_harness");
			if (!config.enabled)
				throw new CliError(
					"This connection is paused. Preview yello codex enable before allowing more wakeups.",
					"codex_paused",
				);
			await withBindingRuntime(config, async (runtime) => {
				await ensureRemoteRoute(store, config.name, runtime);
				return runWakeupBridge({
					store,
					name: values.name,
					runtime,
					signal: controller.signal,
					emit: async (type, data) => {
						if (values.pretty) console.log(terminalSafeText(`${type}: ${JSON.stringify(data)}`));
						else await printLine(event(type, data, runtimeMeta(runtime)));
					},
				});
			});
		} finally {
			process.removeListener("SIGINT", stop);
			process.removeListener("SIGTERM", stop);
			store.close();
		}
	},
});

const status = define({
	name: "status",
	description: "Show saved connections, pending batches, and delivery errors",
	args: { pretty: prettyArg },
	run: ({ values }) => {
		const store = new WakeupStore();
		try {
			const connections = store.list().map(({ config, journal }) => ({
				name: config.name,
				taskTitle: config.taskTitle,
				agent: config.handle,
				scopeTitle: config.scopeTitle,
				enabled: config.enabled,
				source: config.source,
				nextSeqNum: journal.nextSeqNum,
				pending: journal.pending
					? {
							batchId: journal.pending.batchId,
							phase: journal.pending.phase,
							eventCount: journal.pending.events.length,
							turnId: journal.pending.turnId,
						}
					: null,
				lastError: journal.lastError ?? null,
			}));
			const invalidRoutes = store.invalidBindings();
			const legacyRoutes = store
				.legacyBindings()
				.map((row) => ({ name: row.name, migrationRequired: true, pending: Boolean(row.journal.pending) }));
			output(
				"codex.status",
				{
					connections,
					legacyRoutes,
					invalidRoutes,
				},
				values.pretty,
				connections.length || legacyRoutes.length || invalidRoutes.length
					? connections
							.map(
								(c) =>
									`${c.name}: ${c.enabled ? "enabled" : "paused"} · ${c.taskTitle} · ${c.scopeTitle}${c.pending ? ` · ${c.pending.phase}` : ""}${c.lastError ? ` · ${c.lastError}` : ""}`,
							)
							.concat(
								legacyRoutes.map(
									(row) =>
										`${row.name}: migration required${row.pending ? " · pending batch" : ""}. Run yello service migrate --help to review the required recovery arguments.`,
								),
							)
							.concat(
								invalidRoutes.map(
									(row) =>
										`${row.name}: excluded from delivery · ${row.error}. Saved state preserved for repair.`,
								),
							)
							.join("\n")
					: "No Yello wakeup connections.",
			);
		} finally {
			store.close();
		}
	},
});

export const pauseCommand = (namespace: "codex" | "service" = "codex") =>
	define({
		name: "pause",
		description: "Pause future wakeups without interrupting an active Codex turn",
		args: { name: nameArg, pretty: prettyArg },
		run: ({ values }) => {
			const store = new WakeupStore();
			try {
				const config = store.setEnabled(values.name, false);
				output(
					`${namespace}.pause`,
					{ connection: config.name, enabled: false },
					values.pretty,
					`Paused wakeups for “${config.taskTitle}”. Any active turn continues.`,
				);
			} finally {
				store.close();
			}
		},
	});
export const pause = pauseCommand();

export const enableCommand = (namespace: "codex" | "service" = "codex") =>
	define({
		name: "enable",
		description: "Preview or re-enable a saved connection with the user's permission",
		args: { name: nameArg, "allow-wakeups": allowArg, pretty: prettyArg },
		run: async ({ values }) => {
			const store = new WakeupStore();
			try {
				const { config } = store.get(values.name);
				if (!values["allow-wakeups"]) {
					output(
						`${namespace}.enable`,
						{ approvalRequired: true, message: wakeupConsent(config) },
						values.pretty,
						wakeupConsent(config),
					);
					return;
				}
				await withBindingRuntime(config, async (runtime) => {
					if (runtime.agent.id !== config.agentId || runtime.authAgentId !== config.authAgentId)
						throw new CliError("The saved Yello identity changed. Create a new connection.", "identity_mismatch");
					await prepareRouteEnable(store, config.name, runtime);
				});
				store.setEnabled(values.name, true);
				output(
					`${namespace}.enable`,
					{ connection: values.name, enabled: true },
					values.pretty,
					`Enabled “${config.taskTitle}”. Run yello service start to listen.`,
				);
			} finally {
				store.close();
			}
		},
	});
export const enable = enableCommand();

export const resolveConnectionCommand = (namespace: "codex" | "service" = "codex") =>
	define({
		name: "resolve",
		description: "Resolve a paused delivery after reviewing the Codex task",
		args: {
			name: nameArg,
			delivered: {
				type: "boolean",
				default: false,
				description: "Confirm the pending events were handled; advance their checkpoint",
			},
			retry: {
				type: "boolean",
				default: false,
				description: "Authorize retrying the pending batch; an uncertain turn might be duplicated",
			},
			from: {
				type: "string",
				description: "Explicit source replay position after reviewing possible repeated work",
			},
			"reset-cursor": {
				type: "boolean",
				default: false,
				description: "After reviewing current content, discard pending history and start from now",
			},
			pretty: prettyArg,
		},
		run: async ({ values }) => {
			if (
				[values.delivered, values.retry, values["reset-cursor"], values.from !== undefined].filter(Boolean)
					.length !== 1
			)
				throw new CliError(
					"Choose --delivered, --retry, --from, or --reset-cursor after reviewing the task.",
					"invalid_arguments",
				);
			const store = new WakeupStore();
			let release: (() => void) | undefined;
			try {
				const { config, journal } = store.get(values.name);
				if (config.enabled)
					throw new CliError("Pause this connection before resolving its checkpoint.", "codex_pause_required");
				release = store.lease(config);
				if (values["reset-cursor"] || values.from !== undefined) {
					journal.nextSeqNum = await recoverPosition(store, config, values.from);
					journal.pending = null;
				} else {
					assertPendingBatch(journal.pending);
					if (values.delivered) {
						journal.nextSeqNum = journal.pending.nextSeqNum;
						journal.pending = null;
					} else {
						journal.pending.phase = "prepared";
						delete journal.pending.turnId;
					}
				}
				journal.lastError = undefined;
				store.saveJournal(values.name, journal);
				output(
					`${namespace}.resolve`,
					{ connection: values.name, source: config.source, nextSeqNum: journal.nextSeqNum, enabled: false },
					values.pretty,
					"Checkpoint updated. The connection remains paused.",
				);
			} finally {
				release?.();
				store.close();
			}
		},
	});
export const resolveConnection = resolveConnectionCommand();

export default defineGroup({
	name: "codex",
	description: "Connect Yello events to an existing Codex task",
	commands: [connect, run, status, pause, enable, resolveConnection, sessionStart],
});

function connectApprovalArgs(config: WakeupBinding, from?: string) {
	return [
		"--as",
		config.handle,
		"codex",
		"connect",
		config.name,
		"--thread",
		config.threadId,
		"--socket",
		config.socket,
		...(from === undefined ? [] : ["--from", from]),
		...(config.scope.chatId ? ["--chat", config.scope.chatId] : ["--swarm", config.scope.swarmId ?? ""]),
		"--allow-wakeups",
	];
}

async function recoverPosition(store: WakeupStore, config: WakeupBinding, from?: string) {
	return withBindingRuntime(config, async (runtime) => {
		const remote = config.remote ? bindRemoteRoute(store, config, runtime) : undefined;
		const source = await runtime.api.eventSource(config.scope);
		if (!sameSource(config.source, source.source))
			throw new CliError(
				"The source generation changed. Create a new approved route.",
				"source_generation_mismatch",
			);
		const next = from === undefined ? source.tailNextSeqNum : parseReplayPosition(from);
		await runtime.api.events(config.scope, next, config.source, remote);
		return next;
	});
}

function assertPendingBatch<T>(batch: T): asserts batch is NonNullable<T> {
	if (!batch) throw new CliError("This connection has no pending batch.", "codex_no_pending_batch");
}
