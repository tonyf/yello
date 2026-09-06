import { define } from "gunshi";
import {
	enable,
	parseReplayPosition,
	pause,
	resolveConnection,
	resolveScope,
	withBindingRuntime,
} from "@/commands/codex";
import { defineGroup } from "@/commands/group";
import { migrate } from "@/commands/service-migrate";
import { runWakeupBridge } from "@/lib/codex/bridge";
import { CodexClient, codexSocket } from "@/lib/codex/client";
import { bindingName, type WakeupBinding, WakeupStore } from "@/lib/codex/store";
import { CliError, printSuccess } from "@/lib/json-output";
import { withAgentRuntime } from "@/lib/runtime";
import { acknowledgeClaude, runClaudeCollector } from "@/lib/service/claude";
import {
	installService,
	runService,
	serviceRequest,
	startService,
	stopService,
	uninstallService,
} from "@/lib/service/daemon";
import { ensureRemoteRoute, publicBinding, saveApprovedRoute } from "@/lib/service/remote";
import { assertSessionRoute } from "@/lib/service/sessions";

const nameArg = { type: "positional", required: true, description: "Saved route name" } as const;
const lifecycle = (name: string, description: string, action: () => Promise<unknown>) =>
	define({ name, description, run: async () => printSuccess(`service.${name}`, await action()) });
const connect = define({
	name: "connect",
	description: "Preview or approve event delivery to an exact registered session",
	args: {
		name: nameArg,
		session: { type: "string", required: true, description: "Registry ID from service sessions" },
		chat: { type: "string", description: "Chat ID" },
		swarm: { type: "string", description: "Swarm name or ID" },
		from: {
			type: "string",
			description: "Explicit S2 next position to replay; default captures the approval-time tail",
		},
		socket: { type: "string", description: "Codex app-server Unix socket" },
		"allow-delivery": {
			type: "boolean",
			default: false,
			description: "Confirm user permission for this route and any automatic Codex usage",
		},
	},
	run: async ({ values }) => {
		const store = new WakeupStore();
		try {
			const session = store.sessions().find((row) => row.id === values.session);
			if (!session)
				throw new CliError(
					"Session not found. Run its SessionStart hook, then service sessions.",
					"session_not_found",
				);

			await withBindingRuntime(session, async (runtime) => {
				if (runtime.agent.id !== session.agentId || runtime.authAgentId !== session.authAgentId)
					throw new CliError("Saved session identity changed.", "identity_mismatch");
				const scope = await resolveScope(runtime, values.chat, values.swarm);
				const snapshot = await runtime.api.eventSource(scope.scope);
				const preliminary: WakeupBinding = {
					version: 2,
					source: snapshot.source,
					...session,
					name: bindingName(values.name),
					taskTitle: `${session.harness} ${session.threadId}`,
					socket: session.harness === "codex" ? codexSocket(values.socket) : `claude:${session.hostId}`,
					scope: scope.scope,
					scopeTitle: scope.title,
					enabled: true,
					approvedAt: new Date().toISOString(),
				};
				await verifyCodexEndpoint(preliminary);
				const message = `Route ${scope.title} for ${session.handle} to ${session.harness} session ${session.threadId} on machine ${session.hostId} in ${session.cwd}. ${session.harness === "codex" ? "New events can start automatic turns while you are away and use your Codex allowance." : "Events wait for this session's next hook; they do not wake idle Claude Code."} This does not authorize messages or other external actions.`;
				if (!values["allow-delivery"]) {
					printSuccess("service.connect", { approvalRequired: true, message, session: session.id });
					return;
				}
				const current = store.sessions().find((row) => row.id === session.id);
				if (!current) throw new CliError("Session no longer available.", "session_not_found");
				assertSessionRoute(preliminary, current);
				await saveApprovedRoute(
					store,
					preliminary,
					values.from === undefined ? undefined : parseReplayPosition(values.from),
					runtime,
				);
				printSuccess("service.connect", { connection: preliminary.name, message, enabled: true });
			});
		} finally {
			store.close();
		}
	},
});

const worker = define({
	name: "worker",
	description: "Run one approved route (managed by the service)",
	args: { name: nameArg },
	run: async ({ values }) => {
		const store = new WakeupStore();
		const controller = new AbortController();
		const stop = () => controller.abort();
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
		if (process.connected) process.once("disconnect", stop);
		try {
			const { config } = store.get(values.name);
			if (!config.enabled) return;
			if (config.sessionKey) {
				const session = store
					.sessions()
					.find(
						(row) =>
							row.serverUrl === config.serverUrl &&
							row.harness === (config.harness ?? "codex") &&
							row.threadId === config.threadId,
					);
				if (!session) throw new CliError("Session unavailable.", "session_not_found");
				assertSessionRoute(config, session);
			}
			await withBindingRuntime(config, async (runtime) => {
				await ensureRemoteRoute(store, config.name, runtime);
				if (config.harness === "claude") await runClaudeCollector(store, config.name, runtime, controller.signal);
				else
					await runWakeupBridge({
						store,
						name: config.name,
						runtime,
						signal: controller.signal,
						emit: async () => {},
					});
			});
		} catch (error) {
			const current = store.get(values.name);
			current.journal.lastError = error instanceof CliError ? error.code : "service_worker_failed";
			store.saveJournal(values.name, current.journal);
			if (
				error instanceof CliError &&
				["event_route_conflict", "event_route_destination_mismatch", "event_route_disconnected"].includes(
					error.code,
				)
			)
				store.setEnabled(values.name, false);
			throw error;
		} finally {
			store.close();
			process.removeListener("SIGINT", stop);
			process.removeListener("SIGTERM", stop);
			process.removeListener("disconnect", stop);
		}
	},
});

export default defineGroup({
	name: "service",
	description: "Manage local delivery routes and the background event service",
	commands: [
		lifecycle("start", "Start the user service in the background", startService),
		lifecycle("stop", "Stop listening without interrupting harness turns", stopService),
		lifecycle("install", "Install and start at login using launchd or systemd --user", installService),
		lifecycle("uninstall", "Remove login startup and stop the service; preserve routes", uninstallService),
		define({ name: "run", description: "Run the service in the foreground", run: runService }),
		define({
			name: "status",
			description: "Show service health and route delivery state",
			run: async () => {
				const store = new WakeupStore();
				try {
					printSuccess("service.status", {
						service: (await serviceRequest()) ?? { running: false },
						hostId: store.hostId(),
						legacyRoutes: store.legacyBindings().map((row) => ({
							name: row.name,
							version: row.config.version,
							migrationRequired: true,
							pending: Boolean(row.journal.pending),
						})),
						routes: store.list().map(({ config, journal }) => ({
							...publicBinding(config),
							nextSeqNum: journal.nextSeqNum,
							pending: journal.pending
								? {
										batchId: journal.pending.batchId,
										phase: journal.pending.phase,
										eventCount: journal.pending.events.length,
									}
								: null,
							lastError: journal.lastError ?? null,
						})),
					});
				} finally {
					store.close();
				}
			},
		}),
		define({
			name: "sessions",
			description: "List exact sessions recorded on this host",
			run: () => {
				const store = new WakeupStore();
				try {
					printSuccess("service.sessions", { sessions: store.sessions() });
				} finally {
					store.close();
				}
			},
		}),
		define({
			name: "routes",
			description: "List this agent's approved destinations across machines",
			args: { swarms: { type: "boolean", default: false, description: "List swarm routes instead of chat routes" } },
			run: ({ values }) =>
				withAgentRuntime(async (runtime) =>
					printSuccess("service.routes", await runtime.api.eventRoutes(values.swarms ? "swarm" : "chat")),
				),
		}),
		define({
			name: "disconnect",
			description: "Release a paused route from its owning machine after resolving pending delivery",
			args: { name: nameArg },
			run: async ({ values }) => {
				const store = new WakeupStore();
				let release: (() => void) | undefined;
				try {
					const { config, journal } = store.get(values.name);
					if (config.enabled || journal.pending)
						throw new CliError(
							"Pause the route and resolve its pending batch before disconnecting.",
							"event_route_busy",
						);
					release = store.lease(config);
					const remote = config.remote;
					if (remote)
						await withBindingRuntime(config, (runtime) => runtime.api.disconnectEventRoute(remote, config.scope));
					store.markDisconnected(config.name);
					printSuccess("service.disconnect", { connection: config.name, disconnected: true });
				} finally {
					release?.();
					store.close();
				}
			},
		}),
		connect,
		migrate,
		worker,
		pause,
		enable,
		resolveConnection,
		define({
			name: "acknowledge",
			description: "Acknowledge a handled batch from its owning Claude session",
			args: { name: nameArg, batch: { type: "string", required: true, description: "Delivered batch ID" } },
			run: ({ values }) => printSuccess("service.acknowledge", acknowledgeClaude(values.name, values.batch)),
		}),
	],
});

async function verifyCodexEndpoint(config: WakeupBinding) {
	if (config.harness !== "codex") return;
	const client = new CodexClient(config.socket);
	try {
		await client.initialize();
		await client.assertNotArchived(config.threadId);
		const task = await client.readTask(config.threadId);
		if (task.cwd !== config.cwd)
			throw new CliError("Task directory changed. Run its SessionStart hook again.", "session_route_changed");
		config.taskTitle = task.name || config.taskTitle;
	} finally {
		client.close();
	}
}
