import { define } from "gunshi";
import { sessionStart } from "@/commands/codex-session";
import {
	allowArg,
	deliveryConsent,
	enableCommand,
	nameArg,
	output,
	pauseCommand,
	resolveConnectionCommand,
} from "@/commands/delivery";
import { defineGroup } from "@/commands/group";
import { runWakeupBridge } from "@/lib/codex/bridge";
import { CodexClient, codexSocket } from "@/lib/codex/client";
import { terminalSafeText } from "@/lib/format";
import { CliError, event, prettyArg, printLine } from "@/lib/json-output";
import { recoveryCommand } from "@/lib/recovery-command";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { ensureRemoteRoute, saveApprovedRoute } from "@/lib/service/remote";
import { withBindingRuntime } from "@/lib/service/runtime";
import { parseReplayPosition, resolveChatScope } from "@/lib/service/scope";
import { bindingName, type DeliveryBinding, DeliveryStore } from "@/lib/service/store";

const connect = define({
	name: "connect",
	description: "Preview or authorize a named Yello-to-Codex wakeup connection",
	args: {
		name: nameArg,
		thread: { type: "string", description: "Existing Codex task ID (defaults to the current Codex task)" },
		socket: { type: "string", description: "Absolute path to the existing app-server control socket" },
		chat: { type: "string", description: "Watch incoming messages in this chat" },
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
			const scope = await resolveChatScope(runtime, values.chat);
			const snapshot = await runtime.api.eventSource(scope.scope);
			const client = new CodexClient(socket);
			try {
				await client.initialize();
				await client.assertNotArchived(threadId);
				const task = await client.readTask(threadId);
				const config: DeliveryBinding = {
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
				const consent = deliveryConsent(config);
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
				const store = new DeliveryStore();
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

const run = define({
	name: "run",
	description: "Run the authorized wakeup bridge in the foreground; Ctrl+C stops listening",
	args: { name: nameArg, pretty: prettyArg },
	run: async ({ values }) => {
		const store = new DeliveryStore();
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
		const store = new DeliveryStore();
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

export default defineGroup({
	name: "codex",
	description: "Connect Yello events to an existing Codex task",
	commands: [connect, run, status, pauseCommand(), enableCommand(), resolveConnectionCommand(), sessionStart],
});

function connectApprovalArgs(config: DeliveryBinding, from?: string) {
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
		"--chat",
		config.scope.chatId,
		"--allow-wakeups",
	];
}
