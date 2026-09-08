import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { failureCode, failureMessage } from "./delivery/errors";
import { cliInvocation, shellQuote, startCodexWorker } from "./delivery/setup";
import { type BoundaryEvent, catchUp, eligibleReceiver, offerAtBoundary } from "./delivery/turn-boundary";
import { CliError } from "./json-output";
import { getServerUrl } from "./runtime";
import { claudeContext, codexContext, harnessPid, requireNativeId } from "./session-context";
import { openSessions, type SessionStore } from "./session-store";
import type { SessionAssignment } from "./session-types";

export type Harness = "codex" | "claude";
type HookInput = {
	hook_event_name?: string;
	session_id?: string;
	agent_id?: string;
	tool_name?: string;
	tool_input?: Record<string, unknown>;
	stop_hook_active?: boolean;
};

export function nativeHarness(value: string): Harness {
	if (value === "codex" || value === "claude") return value;
	throw new CliError("Use --harness codex or claude.", "invalid_arguments");
}

/**
 * Hook layout per harness. Both harnesses expose the session ID to shell commands themselves, so only Claude
 * subagents need a stamp: their Bash commands share the main session's environment. The stamp is one
 * `export` line, and the installer allows exactly that line so existing Bash permission rules keep matching.
 */
const EVENTS: Record<Harness, string[]> = {
	codex: ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"],
	claude: ["SessionStart", "SubagentStart", "PreToolUse", "UserPromptSubmit", "Stop"],
};
export const CLAUDE_STAMP_RULE = "Bash(export YELLO_NATIVE_CONTEXT=*)";

export function defaultConfigPath(harness: Harness) {
	return harness === "codex"
		? join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "hooks.json")
		: join(homedir(), ".claude", "settings.json");
}
const marker = (harness: Harness) => ` # yello-native:${harness}`;

type Handler = { type?: string; command?: string; [key: string]: unknown };
type Group = { hooks: Handler[]; [key: string]: unknown };
type Configuration = {
	hooks?: Record<string, Group[]>;
	permissions?: { allow?: string[]; [key: string]: unknown };
	[key: string]: unknown;
};

function readConfiguration(path: string): Configuration {
	const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
	const isObject = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value);
	if (!isObject(config) || (config.hooks !== undefined && !isObject(config.hooks)))
		throw new CliError("The native configuration is not a JSON object with a hooks map.", "native_config_invalid");
	return config;
}
function ownedHooks(config: Configuration, harness: Harness) {
	return Object.values(config.hooks ?? {}).flatMap((groups) =>
		(groups ?? [])
			.flatMap((group) => group.hooks ?? [])
			.filter((handler) => handler.command?.endsWith(marker(harness))),
	);
}
function withoutOwnedHooks(config: Configuration, harness: Harness) {
	const hooks: Record<string, Group[]> = {};
	for (const [event, groups] of Object.entries(config.hooks ?? {})) {
		if (!Array.isArray(groups) || groups.some((group) => !group || !Array.isArray(group.hooks)))
			throw new CliError(`Invalid ${event} hooks in native configuration.`, "native_config_invalid");
		const kept = groups
			.map((group) => ({
				...group,
				hooks: group.hooks.filter((handler) => !handler.command?.endsWith(marker(harness))),
			}))
			.filter((group) => group.hooks.length);
		if (kept.length) hooks[event] = kept;
	}
	return hooks;
}

export function hooksInstalled(harness: Harness, configPath = defaultConfigPath(harness)) {
	try {
		return ownedHooks(readConfiguration(configPath), harness).length > 0;
	} catch {
		return false;
	}
}

export function installNative(harness: Harness, configPath?: string) {
	if (process.platform === "win32")
		throw new CliError(
			"Native Yello hooks currently require a POSIX shell. Use WSL or --receive manual.",
			"native_platform_unsupported",
		);
	const path = resolve(configPath ?? defaultConfigPath(harness));
	const config = readConfiguration(path);
	const command = `exec ${[...cliInvocation(), "hook", "run", "--harness", harness].map(shellQuote).join(" ")}${marker(harness)}`;
	const hooks = withoutOwnedHooks(config, harness);
	for (const event of EVENTS[harness])
		hooks[event] = [
			...(hooks[event] ?? []),
			{ ...(event === "PreToolUse" ? { matcher: "Bash" } : {}), hooks: [{ type: "command", command, timeout: 10 }] },
		];
	const next: Configuration = { ...config, hooks };
	if (harness === "claude") {
		const allow = config.permissions?.allow ?? [];
		next.permissions = {
			...config.permissions,
			allow: allow.includes(CLAUDE_STAMP_RULE) ? allow : [...allow, CLAUDE_STAMP_RULE],
		};
	}
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const temp = `${path}.${crypto.randomUUID()}.tmp`;
	writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
	renameSync(temp, path);
	return {
		harness,
		configPath: path,
		state: "installed",
		events: EVENTS[harness],
		message:
			harness === "codex"
				? "Review and trust these hooks in Codex /hooks, then resume the task. Messages arrive at each prompt and turn end; a reachable app-server control socket adds wake-ups while idle."
				: "Restart or resume Claude to load the hooks. Messages arrive at each prompt and turn end; agent status provides a resume command for channel wake-ups.",
	};
}

/** Claude subagent Bash calls are stamped; everything else passes through untouched. */
export function contextHook(harness: Harness, input: HookInput) {
	if (harness !== "claude" || input.hook_event_name !== "PreToolUse" || input.tool_name !== "Bash" || !input.agent_id)
		return {};
	if (typeof input.tool_input?.command !== "string")
		throw new CliError("Native Bash hook is missing its command.", "invalid_hook_input");
	const context = claudeContext(requireNativeId(input.session_id), requireNativeId(input.agent_id));
	return {
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			updatedInput: {
				...input.tool_input,
				command: `export YELLO_NATIVE_CONTEXT=${shellQuote(context.key)}\n${input.tool_input.command}`,
			},
		},
	};
}

function hookContext(harness: Harness, input: HookInput) {
	const sessionId = requireNativeId(input.session_id);
	if (harness === "claude")
		return claudeContext(sessionId, input.agent_id ? requireNativeId(input.agent_id) : undefined);
	return codexContext(input.hook_event_name === "SubagentStart" ? requireNativeId(input.agent_id) : sessionId);
}

function registerChild(sessions: SessionStore, harness: Harness, input: HookInput, contextKey: string) {
	const sessionId = requireNativeId(input.session_id);
	sessions.registerNativeChild(
		contextKey,
		harness === "claude" ? claudeContext(sessionId).key : codexContext(sessionId).key,
	);
	return `Yello context ${contextKey} is a native child and is unassigned. It cannot be woken automatically; select an identity with yello agent use <owner/agent> --receive manual if this subagent needs one.`;
}

/** Claude reuses one process across /clear; the receiver of the session that ended is told why it is idle. */
function registerClaudeSession(sessions: SessionStore, contextKey: string) {
	const previous = sessions.nativeSession(harnessPid());
	sessions.registerNativeSession(harnessPid(), contextKey);
	const stale = previous && previous !== contextKey ? sessions.get(previous, getServerUrl()) : null;
	if (stale?.receiverId)
		sessions.receivers.status(stale.receiverId, {
			state: "idle",
			code: "claude_session_changed",
			message: "Claude's main session changed. Select an identity in the new session.",
		});
}

async function resumeCodexWorker(sessions: SessionStore, assignment: SessionAssignment) {
	if (assignment.state !== "active" || assignment.preference !== "auto" || !assignment.receiverId) return;
	const state = sessions.receivers.get(assignment.receiverId);
	const socketPath = state.receiver.endpoint.harness === "codex" ? state.receiver.endpoint.socketPath : undefined;
	if (!state.enabled || !socketPath || !existsSync(socketPath)) return;
	if (!sessions.receivers.worker(assignment.receiverId)?.running) await startCodexWorker(assignment.receiverId);
}

async function lifecycle(sessions: SessionStore, harness: Harness, input: HookInput, contextKey: string) {
	if (input.hook_event_name === "SubagentStart") return registerChild(sessions, harness, input, contextKey);
	if (harness === "claude") registerClaudeSession(sessions, contextKey);
	const assignment = sessions.get(contextKey, getServerUrl());
	if (assignment) await resumeCodexWorker(sessions, assignment);
	return assignment
		? `Yello context ${contextKey} has identity ${assignment.handle}, receive preference ${assignment.preference}. Use yello agent status for delivery state.`
		: `Yello context ${contextKey} is unassigned. Select existing authorized credentials with yello agent use <owner/agent>.`;
}

async function boundary(sessions: SessionStore, harness: Harness, input: HookInput, event: BoundaryEvent) {
	const context = hookContext(harness, input);
	const eligible = eligibleReceiver(sessions, context, getServerUrl());
	if (!eligible) return {};
	const store = sessions.receivers;
	let content: string | null;
	try {
		if (!store.worker(eligible.receiverId)?.running) await catchUp(store, eligible.receiverId, Date.now);
		if (!store.get(eligible.receiverId).enabled) return {}; // catch-up recorded why the receiver stopped
		content = offerAtBoundary(store, eligible.receiverId, event, input.stop_hook_active === true, Date.now());
	} catch (error) {
		// A hook failure must never fail the user's turn; the receiver records why it is idle.
		if (store.get(eligible.receiverId).status.state !== "needs_attention")
			store.status(eligible.receiverId, {
				state: "retrying",
				code: failureCode(error),
				message: failureMessage(error),
			});
		return {};
	}
	if (!content) return {};
	if (event === "UserPromptSubmit")
		return { hookSpecificOutput: { hookEventName: event, additionalContext: content } };
	return {
		decision: "block",
		reason: `Yello delivered an event before this turn ended. Handle it and acknowledge it, then finish.\n${content}`,
	};
}

export async function nativeHook(harness: Harness, input: HookInput) {
	const event = input.hook_event_name;
	if (event === "PreToolUse") return contextHook(harness, input);
	if (event !== "SessionStart" && event !== "SubagentStart" && event !== "UserPromptSubmit" && event !== "Stop")
		return {};
	const sessions = openSessions();
	try {
		if (event === "UserPromptSubmit" || event === "Stop") return await boundary(sessions, harness, input, event);
		const additionalContext = await lifecycle(sessions, harness, input, hookContext(harness, input).key);
		return { hookSpecificOutput: { hookEventName: event, additionalContext } };
	} finally {
		sessions.close();
	}
}
