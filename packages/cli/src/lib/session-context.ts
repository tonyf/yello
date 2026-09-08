import { CliError } from "@/lib/json-output";

/**
 * Which native context a CLI invocation belongs to.
 *
 * Harness environment (verified against Codex 0.153 and Claude Code 2.1.259; neither is documented):
 * - Codex sets `CODEX_THREAD_ID` for shell commands; subagent threads carry their own thread ID.
 * - Claude Code sets `CLAUDE_CODE_SESSION_ID` and `CLAUDE_PID` for Bash commands, hook processes, and
 *   stdio MCP servers. Subagent Bash commands share the main session's variables, so the installed
 *   PreToolUse hook stamps subagent invocations with `YELLO_NATIVE_CONTEXT` (see native-integration).
 * - `YELLO_AGENT_SESSION` names a standalone context for other harnesses. It never applies inside a native
 *   context; a conflict is an error rather than a silent choice.
 */
export type SessionContext =
	| { key: string; harness: "codex"; sessionId: string }
	| { key: string; harness: "claude"; sessionId: string; agentId?: string }
	| { key: string; harness: "standalone"; source: "flag" | "environment" };

const nativeId = /^[a-zA-Z0-9_-]{1,128}$/;

export function requireNativeId(value: unknown): string {
	if (typeof value !== "string" || !nativeId.test(value))
		throw new CliError("A valid native session or agent ID is required.", "invalid_session_context");
	return value;
}

export function codexContext(threadId: string): SessionContext {
	return { key: `codex:${requireNativeId(threadId)}`, harness: "codex", sessionId: threadId };
}

export function claudeContext(sessionId: string, agentId?: string): SessionContext {
	requireNativeId(sessionId);
	if (agentId !== undefined) requireNativeId(agentId);
	return {
		key: `claude:${sessionId}:${agentId ? `agent:${agentId}` : "main"}`,
		harness: "claude",
		sessionId,
		...(agentId ? { agentId } : {}),
	};
}

export function parseNativeContext(key: string): SessionContext {
	const parts = key.split(":");
	if (parts[0] === "codex" && parts.length === 2) return codexContext(parts[1]);
	if (parts[0] === "claude" && parts[2] === "main" && parts.length === 3) return claudeContext(parts[1]);
	if (parts[0] === "claude" && parts[2] === "agent" && parts.length === 4) return claudeContext(parts[1], parts[3]);
	throw new CliError("Native invocation context is invalid. Reinstall the Yello hooks.", "invalid_session_context");
}

function standalone(value: string, source: "flag" | "environment"): SessionContext {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: user-provided keys must be printable
	if (value.length > 256 || /[\x00-\x1f\x7f]/.test(value))
		throw new CliError(
			"Use a unique session name without control characters (up to 256 characters).",
			"invalid_session_context",
		);
	return { key: `explicit:${value}`, harness: "standalone", source };
}

function stampedContext(stamp: string, codex?: string, claude?: string): SessionContext {
	const context = parseNativeContext(stamp);
	const native = context.harness === "codex" ? codex : claude;
	if (context.harness === "standalone" || (native && native !== context.sessionId))
		throw new CliError(
			"YELLO_NATIVE_CONTEXT does not match this session. Reinstall the Yello hooks.",
			"session_context_conflict",
		);
	return context;
}

export function resolveSessionContext(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): SessionContext {
	if (explicit?.trim()) return standalone(explicit.trim(), "flag");
	const stamped = env.YELLO_NATIVE_CONTEXT?.trim();
	const codex = env.CODEX_THREAD_ID?.trim();
	const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
	const alias = env.YELLO_AGENT_SESSION?.trim();
	if (alias && (stamped || codex || claude))
		throw new CliError(
			"YELLO_AGENT_SESSION cannot select an identity inside a native session. Clear it, or select the identity with agent use.",
			"session_context_conflict",
		);
	if (stamped) return stampedContext(stamped, codex, claude);
	if (codex && claude)
		throw new CliError(
			"Both Codex and Claude session variables are set. Clear the one that does not apply.",
			"session_context_conflict",
		);
	if (codex) return codexContext(codex);
	if (claude) return claudeContext(claude);
	if (alias) return standalone(alias, "environment");
	throw new CliError(
		"No agent context was detected. Run inside Codex or Claude Code, or set a unique YELLO_AGENT_SESSION for a standalone context.",
		"session_context_required",
	);
}

/** Main Codex tasks and main Claude sessions can be woken; children are served at turn boundaries only by hand. */
export function supportsAutomaticDelivery(context: SessionContext): boolean {
	return context.harness === "codex" || (context.harness === "claude" && !context.agentId);
}

/** The PID of the harness process that owns this invocation, when the harness exposes it. */
export function harnessPid(env: Record<string, string | undefined> = process.env): number {
	const claude = Number(env.CLAUDE_PID);
	return Number.isInteger(claude) && claude > 0 ? claude : process.ppid;
}
