import { spawn } from "node:child_process";
import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { FileAgentStorage } from "@/lib/agent-storage";
import { currentCliArguments } from "@/lib/current-cli";
import { expireEndedAgent } from "@/lib/hooks/archive-agent";
import { superviseCodex } from "@/lib/hooks/codex-supervisor";
import { runConnector } from "@/lib/hooks/connector";
import { hookSessionEnd } from "@/lib/hooks/deliver";
import { startupLease } from "@/lib/hooks/identity";
import { hookHost, parseHookInput, readHookInput } from "@/lib/hooks/input";
import { installHook, uninstallHook, PLUGIN_MARKETPLACE } from "@/lib/hooks/install";
import { claudeRegistrationPath, piRegistrationPath } from "@/lib/hooks/native-paths";
import { promptCheck } from "@/lib/hooks/prompt-check";
import { hookOutput, sessionStartup } from "@/lib/hooks/startup";
import { CliError, errorDocument, printSuccess } from "@/lib/json-output";
import { childEnvironment } from "@/lib/paths";
import { requestScope } from "@/lib/request";
import { getServerUrl } from "@/lib/runtime";
import { resolveSessionContext } from "@/lib/session-context";

const viaArg = { type: "string" as const, required: true as const, description: "Coding tool: codex, claude, or pi" };

const start = define({
	name: "session-start",
	description: "Initialize the native thread identified by SessionStart hook input",
	args: { via: viaArg, "native-socket": { type: "string", description: "Codex app-server socket override" } },
	run: async ({ values }) => {
		const via = hookHost(values.via);

		if (via !== "codex" && values["native-socket"])
			throw new CliError("--native-socket is Codex only.", "invalid_arguments");
		const signal = AbortSignal.timeout(30000);
		const { context, cwd } = parseHookInput(await readHookInput(signal), via);

		const result = await requestScope.run(signal, () =>
			sessionStartup(
				context,
				via,
				values["native-socket"] ?? (via === "codex" ? process.env.YELLO_CODEX_NATIVE_SOCKET : undefined),
				signal,
				cwd,
			),
		);

		console.log(JSON.stringify(hookOutput(result, via)));
	},
});

const check = define({
	name: "prompt-check",
	description: "Ask the agent to arm the Yello stream again when UserPromptSubmit finds it disconnected",
	args: { via: viaArg },
	run: async ({ values }) => {
		if (hookHost(values.via) !== "claude") throw new CliError("prompt-check is Claude only.", "invalid_arguments");
		const signal = AbortSignal.timeout(4000);
		const { context } = parseHookInput(await readHookInput(signal), "claude", ["UserPromptSubmit"]);
		const instruction = await requestScope.run(signal, () => promptCheck(context, getServerUrl()));

		// Silence is the healthy result; only a missing stream adds context to the prompt.
		if (instruction)
			console.log(
				JSON.stringify({
					hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: instruction },
				}),
			);
	},
});

const install = define({
	name: "install",
	description: "Install the Yello plugin through the coding tool's plugin commands",
	args: {
		via: { ...viaArg, description: "Coding tool: codex, claude, pi, or all" },
		marketplace: { type: "string", default: PLUGIN_MARKETPLACE, description: "Marketplace repository or path" },
	},
	run: ({ values }) => {
		const hosts = values.via === "all" ? (["codex", "claude", "pi"] as const) : [hookHost(values.via)];

		const results = hosts.map((host) => {
			try {
				return installHook(host, values.marketplace);
			} catch (error) {
				return {
					via: host,
					configuration: "failed",
					error:
						error instanceof CliError
							? { code: error.code, message: error.message }
							: { code: "plugin_install_failed", message: "Unable to install the plugin." },
				};
			}
		});

		if (results.some((result) => result.configuration === "failed")) {
			const failure = {
				...errorDocument(new CliError("One or more host plugins could not be installed.", "plugin_install_failed")),
				command: "hooks.install",
				data: { results },
			};

			process.stderr.write(`${JSON.stringify(failure)}\n`);
			process.exitCode = 1;

			return;
		}

		printSuccess("hooks.install", { results });
	},
});

const uninstall = define({
	name: "uninstall",
	description: "Uninstall the Yello plugin through the coding tool's plugin commands",
	args: {
		via: { ...viaArg, description: "Coding tool: codex, claude, pi, or all" },
		marketplace: {
			type: "string",
			default: PLUGIN_MARKETPLACE,
			description: "Pi package repository or path used at installation",
		},
	},
	run: ({ values }) => {
		const hosts = values.via === "all" ? (["codex", "claude", "pi"] as const) : [hookHost(values.via)];

		const results = hosts.map((host) => {
			try {
				return uninstallHook(host, values.marketplace);
			} catch (error) {
				return {
					via: host,
					configuration: "failed",
					error:
						error instanceof CliError
							? { code: error.code, message: error.message }
							: { code: "plugin_uninstall_failed", message: "Unable to uninstall the plugin." },
				};
			}
		});

		printSuccess("hooks.uninstall", { results });

		if (results.some((result) => result.configuration === "failed")) process.exitCode = 1;
	},
});

const channel = define({
	name: "channel",
	description: "Serve the Claude Code channel for the Claude process that launched this MCP server",
	run: async () => {
		await runConnector({
			via: "claude",
			serverUrl: getServerUrl(),
			registration: claudeRegistrationPath(process.ppid),
			hostPid: process.ppid,
		});
	},
});

const pi = define({
	name: "pi",
	description: "Run the connector owned by the Yello pi extension",
	args: { context: { type: "string", required: true, description: "Pi session ID" } },
	run: async ({ values }) => {
		const context = resolveSessionContext(undefined, { PI_SESSION_ID: values.context });
		await runConnector({
			via: "pi",
			contextKey: context.key,
			serverUrl: getServerUrl(),
			registration: piRegistrationPath(values.context),
			hostPid: process.ppid,
			cwd: process.cwd(),
		});
	},
});

const connect = define({
	name: "connect",
	description: "Run the Codex thread connector that session-start spawns",
	args: {
		context: { type: "string", required: true, description: "Codex thread ID" },
		"native-socket": {
			type: "string",
			description: "App-server socket hosting the thread (exclusive with --desktop-socket)",
		},
		"desktop-socket": { type: "string", description: "Desktop IPC router with an existing owner of this task" },
		registration: { type: "string", required: true, description: "Private registration file path" },
		"supervisor-pid": { type: "number", description: "Owning supervisor process for this worker" },
		supervise: {
			type: "boolean",
			description: "Restart this thread connector after a crash while its host remains available",
		},
	},
	run: async ({ values }) => {
		const options = {
			via: "codex" as const,
			contextKey: resolveSessionContext(undefined, { CODEX_THREAD_ID: values.context }).key,
			serverUrl: getServerUrl(),
			registration: values.registration,
			nativeSocket: values["native-socket"],
			desktopSocket: values["desktop-socket"],
			supervisorPid: values["supervisor-pid"],
		};

		if (values.supervise) await superviseCodex(options);
		else {
			const outcome = await runConnector(options);

			if (outcome.kind === "retry") process.exitCode = 75;
			else if (outcome.kind === "failed") {
				process.stdout.write(JSON.stringify({ code: outcome.code }) + "\n");
				process.exitCode = 76;
			}
		}
	},
});

const socketArg = { type: "string" as const, description: "Codex app-server socket override" };

function codexOnly(value: string, flags: { "native-socket"?: string }) {
	const via = hookHost(value);

	if (via !== "codex") throw new CliError("This hook is Codex only. Use --via codex.", "invalid_arguments");

	return flags["native-socket"] ?? process.env.YELLO_CODEX_NATIVE_SOCKET;
}

// Older installed plugins may still invoke this command. Stay silent and never collect input.
const deliver = define({
	name: "deliver",
	description: "Compatibility no-op for older Codex plugins",
	args: { via: viaArg, "native-socket": socketArg },
	run: ({ values }) => {
		codexOnly(values.via, values);
	},
});

const end = define({
	name: "session-end",
	description:
		"Release this thread's Yello connector when Codex or Claude Code ends the session (SessionEnd hook input)",
	args: {
		via: viaArg,
		context: { type: "string", description: "Internal: the ended Claude session, retired by a detached worker" },
		generation: { type: "string", description: "Internal: the ended session's connector generation" },
	},
	run: async ({ values }) => {
		const via = hookHost(values.via);

		if (via === "pi") throw new CliError("Use --via codex or --via claude.", "invalid_arguments");

		if (values.context !== undefined) {
			if (via !== "claude") throw new CliError("--context is Claude only.", "invalid_arguments");
			const context = resolveSessionContext(undefined, { CLAUDE_CODE_SESSION_ID: values.context });
			// The startup lease serializes this worker with a SessionStart resuming the same session:
			// whichever runs second sees the other's result.
			const release = await startupLease(context.key, AbortSignal.timeout(10000)).catch(() => undefined);

			if (!release) return;

			try {
				const signal = AbortSignal.timeout(10000);
				await requestScope
					.run(signal, () => expireEndedAgent(context.key, values.generation ?? null))
					.catch(() => false);
			} finally {
				release();
			}

			return;
		}

		const signal = AbortSignal.timeout(via === "claude" ? 1000 : 2500);
		const { context } = parseHookInput(await readHookInput(signal), via, ["SessionEnd"]);

		if (via === "codex") {
			await hookSessionEnd(context, signal).catch(() => false);

			return;
		}

		// Claude Code finishes SessionEnd hooks before the next SessionStart, so the channel releases
		// the ended session here: it rotates its generation on receipt, and any later bind, a
		// same-session resume included, attaches under a new one. Nothing signed under the old
		// identity can then reactivate the runtime this session leaves behind.
		const generation = new FileAgentStorage().getNativeAttachment(context.key)?.connection.generation;
		await hookSessionEnd(context, AbortSignal.timeout(800)).catch(() => false);
		// Claude Code cancels plugin SessionEnd hooks after 1.5 seconds whatever their timeout, too
		// soon for a server round trip. A detached worker expires the runtime after Claude exits.
		const executable = currentCliArguments();
		spawn(
			executable[0] ?? process.execPath,
			[
				...executable.slice(1),
				"hooks",
				"session-end",
				"--via",
				"claude",
				"--context",
				context.key.slice("claude:".length),
				...(generation ? ["--generation", generation] : []),
			],
			{ detached: true, stdio: "ignore", env: childEnvironment() },
		).unref();
	},
});

export default defineGroup({
	name: "hooks",
	description: "Native session startup and host integration",
	commands: [install, uninstall, start, check, deliver, end, channel, connect, pi],
});
