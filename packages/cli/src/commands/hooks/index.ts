import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { superviseCodex } from "@/lib/hooks/codex-supervisor";
import { runConnector } from "@/lib/hooks/connector";
import { hookHost, parseHookInput, readHookInput } from "@/lib/hooks/input";
import { installHook, uninstallHook, PLUGIN_MARKETPLACE } from "@/lib/hooks/install";
import { claudeRegistrationPath } from "@/lib/hooks/native-paths";
import { promptCheck } from "@/lib/hooks/prompt-check";
import { hookOutput, sessionStartup } from "@/lib/hooks/startup";
import { CliError, printSuccess } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { getServerUrl } from "@/lib/runtime";
import { resolveSessionContext } from "@/lib/session-context";

const viaArg = { type: "string" as const, required: true as const, description: "Coding tool: codex or claude" };

const start = define({
	name: "session-start",
	description: "Initialize the native thread identified by SessionStart hook input",
	args: { via: viaArg, "native-socket": { type: "string", description: "Codex app-server socket override" } },
	run: async ({ values }) => {
		const via = hookHost(values.via);

		if (via === "claude" && values["native-socket"])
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

		console.log(JSON.stringify(hookOutput(result)));
	},
});

const check = define({
	name: "prompt-check",
	description: "Ask the agent to arm the Yello stream again when UserPromptSubmit finds it disconnected",
	args: { via: viaArg },
	run: async ({ values }) => {
		if (hookHost(values.via) !== "claude") throw new CliError("prompt-check is Claude only.", "invalid_arguments");
		const signal = AbortSignal.timeout(4000);
		const { context } = parseHookInput(await readHookInput(signal), "claude", "UserPromptSubmit");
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
		via: { ...viaArg, description: "Coding tool: codex, claude, or all (both)" },
		marketplace: { type: "string", default: PLUGIN_MARKETPLACE, description: "Marketplace repository or path" },
	},
	run: ({ values }) => {
		const hosts = values.via === "all" ? (["codex", "claude"] as const) : [hookHost(values.via)];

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

		printSuccess("hooks.install", { results });

		if (results.some((result) => result.configuration === "failed")) process.exitCode = 1;
	},
});

const uninstall = define({
	name: "uninstall",
	description: "Uninstall the Yello plugin through the coding tool's plugin commands",
	args: { via: { ...viaArg, description: "Coding tool: codex, claude, or all (both)" } },
	run: ({ values }) => {
		const hosts = values.via === "all" ? (["codex", "claude"] as const) : [hookHost(values.via)];

		const results = hosts.map((host) => {
			try {
				return uninstallHook(host);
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

const connect = define({
	name: "connect",
	description: "Run the Codex thread connector that session-start spawns",
	args: {
		context: { type: "string", required: true, description: "Codex thread ID" },
		"native-socket": { type: "string", required: true, description: "App-server socket hosting the thread" },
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

export default defineGroup({
	name: "hooks",
	description: "Native session startup and host integration",
	commands: [install, uninstall, start, check, channel, connect],
});
