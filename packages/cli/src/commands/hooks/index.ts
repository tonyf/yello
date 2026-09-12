import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { runConnector } from "@/lib/hooks/connector";
import { hookHost, parseHookInput, readHookInput } from "@/lib/hooks/input";
import { installHook } from "@/lib/hooks/install";
import { hookOutput, sessionStartup } from "@/lib/hooks/startup";
import { CliError, printSuccess } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { getServerUrl } from "@/lib/runtime";
import { resolveSessionContext } from "@/lib/session-context";

const viaArg = { type: "string" as const, required: true as const, description: "Coding tool: codex or claude" };

const start = define({
	name: "session-start",
	description: "Initialize the native thread identified by SessionStart hook input",
	args: { via: viaArg, "native-socket": { type: "string" } },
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

const install = define({
	name: "install",
	description: "Register the opt-in SessionStart hook in host configuration",
	args: {
		via: { ...viaArg, description: "Coding tool: codex, claude, or all (both)" },
		scope: { type: "string", default: "user" },
	},
	run: ({ values }) => {
		if (values.scope !== "user" && values.scope !== "project")
			throw new CliError("Use --scope user or project.", "invalid_arguments");
		const scope = values.scope;
		const hosts = values.via === "all" ? (["codex", "claude"] as const) : [hookHost(values.via)];

		const results = hosts.map((host) => {
			try {
				return installHook(host, scope);
			} catch (error) {
				return {
					via: host,
					configuration: "failed",
					error:
						error instanceof CliError
							? { code: error.code, message: error.message }
							: { code: "hook_install_failed", message: "Unable to install the host hook." },
				};
			}
		});

		printSuccess("hooks.install", { results });

		if (results.some((result) => result.configuration === "failed")) process.exitCode = 1;
	},
});

const connect = define({
	name: "connect",
	description: "Run the host-owned native connector without selecting a chat",
	args: {
		via: viaArg,
		context: { type: "string", required: true },
		registration: { type: "string", required: true },
		"native-socket": { type: "string" },
		"channel-enabled": {
			type: "boolean",
			description: "Host integration confirms this MCP server is enabled as a channel",
		},
	},
	run: ({ values }) => {
		const via = hookHost(values.via);

		const context = resolveSessionContext(
			undefined,
			via === "codex" ? { CODEX_THREAD_ID: values.context } : { CLAUDE_CODE_SESSION_ID: values.context },
		);

		if (via === "codex" && !values["native-socket"])
			throw new CliError("Codex requires --native-socket.", "invalid_arguments");

		return runConnector({
			via,
			contextKey: context.key,
			serverUrl: getServerUrl(),
			registration: values.registration,
			nativeSocket: values["native-socket"],
			channelEnabled: values["channel-enabled"],
		});
	},
});

export default defineGroup({
	name: "hooks",
	description: "Opt-in native session startup and host integration",
	commands: [install, start, connect],
});
