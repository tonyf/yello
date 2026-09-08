import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cliInvocation, shellQuote, startCodexWorker } from "./delivery/setup";
import { CliError } from "./json-output";
import { getServerUrl } from "./runtime";
import { claudeContext, codexContext, requireNativeId, type SessionContext } from "./session-context";
import { openSessions, type SessionStore } from "./session-store";
import type { SessionAssignment } from "./session-types";

type Harness = "codex" | "claude";
type HookInput = {
	hook_event_name?: string;
	session_id?: string;
	agent_id?: string;
	tool_name?: string;
	tool_input?: Record<string, unknown>;
	source?: string;
};
export function nativeHarness(value: string): Harness {
	if (value === "codex" || value === "claude") return value;
	throw new CliError("Use --harness codex or claude.", "invalid_arguments");
}

/** Rewrite every Bash invocation, including compound and indirect CLI calls. Preserve the full tool input. */
export function contextHook(harness: Harness, input: HookInput) {
	if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Bash") return {};
	if (typeof input.tool_input?.command !== "string")
		throw new CliError("Native Bash hook is missing its command.", "invalid_hook_input");
	const prefix =
		harness === "claude"
			? `export CLAUDE_CODE_SESSION_ID=${shellQuote(requireNativeId(input.session_id))}\nexport YELLO_NATIVE_CONTEXT=${shellQuote(claudeContext(requireNativeId(input.session_id), input.agent_id).key)}\nunset CODEX_THREAD_ID YELLO_AGENT_SESSION\n`
			: `export YELLO_NATIVE_CONTEXT="codex:\${CODEX_THREAD_ID:?Codex did not provide this task ID}"\nunset CLAUDE_CODE_SESSION_ID YELLO_AGENT_SESSION\n`;
	return {
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			// Codex 0.153.4 requires allow for argument rewriting. Its PreToolUse result carries only
			// block/continue + updated arguments; sandbox and exec approval checks still run afterward.
			// Claude's allow would skip approval, so it is deliberately omitted there.
			...(harness === "codex" ? { permissionDecision: "allow" } : {}),
			updatedInput: { ...input.tool_input, command: prefix + input.tool_input.command },
		},
	};
}

async function resumeEnabled(sessions: SessionStore, assignment: SessionAssignment | null) {
	if (assignment?.state !== "active" || assignment.preference !== "auto" || !assignment.receiverId) return;
	const state = sessions.receivers.get(assignment.receiverId);
	if (
		state.enabled &&
		state.receiver.endpoint.harness === "codex" &&
		!sessions.receivers.worker(assignment.receiverId)?.running
	)
		await startCodexWorker(assignment.receiverId);
}

function registerContext(sessions: SessionStore, harness: Harness, input: HookInput, context: SessionContext) {
	if (harness === "codex" && input.hook_event_name === "SubagentStart")
		sessions.receivers.registerNativeChild(context.key, codexContext(requireNativeId(input.session_id)).key);
	if (harness === "claude" && input.hook_event_name === "SessionStart") {
		// Claude Code also supplies its process-start session ID to hooks. SessionStart input is authoritative after /clear.
		// https://code.claude.com/docs/en/env-vars#claude-code-session-id
		const previous = process.env.CLAUDE_CODE_SESSION_ID;
		sessions.receivers.registerNativeContext(
			context.key,
			process.ppid,
			previous ? claudeContext(previous).key : undefined,
		);
	}
}

export async function nativeHook(harness: Harness, input: HookInput) {
	if (input.hook_event_name === "PreToolUse") return contextHook(harness, input);
	if (input.hook_event_name !== "SessionStart" && input.hook_event_name !== "SubagentStart") return {};
	const context =
		harness === "claude"
			? claudeContext(
					requireNativeId(input.session_id),
					input.hook_event_name === "SubagentStart" ? input.agent_id : undefined,
				)
			: codexContext(
					requireNativeId(input.hook_event_name === "SubagentStart" ? input.agent_id : input.session_id),
					"integration",
				);
	const sessions = openSessions();
	try {
		registerContext(sessions, harness, input, context);
		const assignment = sessions.get(context.key, getServerUrl());
		await resumeEnabled(sessions, assignment);
		return {
			hookSpecificOutput: {
				hookEventName: input.hook_event_name,
				additionalContext: assignment
					? `Yello context ${context.key} has identity ${assignment.handle}, receive preference ${assignment.preference}. Use yello agent status for verified receipt progress.`
					: `Yello context ${context.key} is unassigned. Select existing authorized credentials with yello agent use <owner/agent>. Claude subagents require --receive manual.`,
			},
		};
	} finally {
		sessions.close();
	}
}

type Handler = { type?: string; command?: string; [key: string]: unknown };
type Group = { hooks: Handler[]; [key: string]: unknown };
type Configuration = {
	hooks?: Record<string, Group[]>;
	permissions?: { allow?: string[]; [key: string]: unknown };
	[key: string]: unknown;
};
// Claude evaluates each rewritten shell subcommand. Permit only the hook's environment
// setup so existing rules still decide the original command; never return permissionDecision: allow.
export const CLAUDE_CONTEXT_PERMISSIONS = [
	"Bash(export CLAUDE_CODE_SESSION_ID=*)",
	"Bash(export YELLO_NATIVE_CONTEXT=*)",
	"Bash(unset CODEX_THREAD_ID YELLO_AGENT_SESSION)",
];
function readConfiguration(path: string): Configuration {
	const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
	if (
		!config ||
		typeof config !== "object" ||
		Array.isArray(config) ||
		(config.hooks !== undefined && (!config.hooks || typeof config.hooks !== "object" || Array.isArray(config.hooks)))
	)
		throw new CliError("The native configuration is not a JSON object with a hooks map.", "native_config_invalid");
	return config;
}

function removeOwnedHooks(config: Configuration, marker: string) {
	const hooks = { ...config.hooks };
	for (const [event, groups] of Object.entries(hooks)) {
		if (!Array.isArray(groups) || groups.some((group) => !group || !Array.isArray(group.hooks)))
			throw new CliError(`Invalid ${event} hooks in native configuration.`, "native_config_invalid");
		hooks[event] = groups
			.map((group) => ({ ...group, hooks: group.hooks.filter((handler) => !handler.command?.endsWith(marker)) }))
			.filter((group) => group.hooks.length);
	}
	return hooks;
}

function configurationTarget(path: string) {
	let target = path;
	for (let depth = 0; depth < 40; depth++) {
		if (!lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return target;
		target = resolve(dirname(target), readlinkSync(target));
	}
	throw new CliError("The native configuration has too many symbolic links.", "native_config_invalid");
}

export function installNative(harness: Harness, configPath?: string) {
	if (process.platform === "win32")
		throw new CliError(
			"Native Yello hooks currently require a POSIX shell. Use WSL or explicit manual mode.",
			"native_platform_unsupported",
		);
	const path = resolve(
		configPath ??
			(harness === "codex"
				? join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "hooks.json")
				: join(homedir(), ".claude", "settings.json")),
	);
	const target = configurationTarget(path);
	const config = readConfiguration(target);
	const marker = ` # yello-native:${harness}`;
	const command = `exec ${[...cliInvocation(), "hook", "run", "--harness", harness].map(shellQuote).join(" ")}${marker}`;
	const hooks = removeOwnedHooks(config, marker);
	for (const event of ["SessionStart", "PreToolUse", ...(harness === "codex" ? ["SubagentStart"] : [])]) {
		hooks[event] = [
			...(hooks[event] ?? []),
			{ ...(event === "PreToolUse" ? { matcher: "Bash" } : {}), hooks: [{ type: "command", command, timeout: 10 }] },
		];
	}
	if (harness === "claude") configureContextPermissions(config);
	const content = `${JSON.stringify({ ...config, hooks }, null, 2)}\n`;
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	const temp = `${target}.${crypto.randomUUID()}.tmp`;
	writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
	renameSync(temp, target);
	return {
		harness,
		configPath: path,
		state: "installed",
		message:
			harness === "codex"
				? "Review and trust these hooks in Codex /hooks, then resume the existing task. A reachable app-server control socket is required for automatic delivery."
				: "Restart or resume Claude to load the context hooks. agent use will provide the exact command to attach its session channel; channel access depends on native version and organization policy.",
	};
}

function configureContextPermissions(config: Configuration) {
	if (config.permissions && (typeof config.permissions !== "object" || Array.isArray(config.permissions)))
		throw new CliError("Invalid native permissions configuration.", "native_config_invalid");
	const allow = config.permissions?.allow ?? [];
	if (!Array.isArray(allow) || allow.some((rule) => typeof rule !== "string"))
		throw new CliError("Invalid native permission allow rules.", "native_config_invalid");
	config.permissions = { ...config.permissions, allow: [...new Set([...allow, ...CLAUDE_CONTEXT_PERMISSIONS])] };
}
