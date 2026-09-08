import { CliError } from "@/lib/json-output";

/**
 * Which native context a CLI invocation belongs to.
 *
 * Harness environment (verified against Codex 0.153 and Claude Code 2.1.259; neither is documented):
 * - Codex sets `CODEX_THREAD_ID` for shell commands. A subagent runs in a thread of its own, so it is its
 *   own context: it can select an identity and is served at its turn boundaries, but cannot be pushed to.
 * - Claude Code sets `CLAUDE_CODE_SESSION_ID` and `CLAUDE_PID` for Bash commands, hook processes, and
 *   stdio MCP servers. Subagents share the main session's variables, so they are the same context and
 *   identity; only the main session's turns receive messages.
 * - `YELLO_AGENT_SESSION` names a standalone context for other harnesses. It never applies inside a native
 *   context; a conflict is an error rather than a silent choice.
 *
 * Contexts follow the harness exactly; the CLI adds no mapping of its own.
 */
export type SessionContext =
	| { key: string; harness: "codex"; sessionId: string }
	| { key: string; harness: "claude"; sessionId: string }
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

export function claudeContext(sessionId: string): SessionContext {
	return { key: `claude:${requireNativeId(sessionId)}:main`, harness: "claude", sessionId };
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

export function resolveSessionContext(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): SessionContext {
	if (explicit?.trim()) return standalone(explicit.trim(), "flag");
	const codex = env.CODEX_THREAD_ID?.trim();
	const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
	const alias = env.YELLO_AGENT_SESSION?.trim();
	if (alias && (codex || claude))
		throw new CliError(
			"YELLO_AGENT_SESSION cannot select an identity inside a native session. Clear it, or select the identity with agent use.",
			"session_context_conflict",
		);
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

/** Native contexts can be woken by a push path; standalone harnesses are served by polling commands only. */
export function supportsAutomaticDelivery(context: SessionContext): boolean {
	return context.harness !== "standalone";
}

/** The PID of the harness process that owns this invocation, when the harness exposes it. */
export function harnessPid(env: Record<string, string | undefined> = process.env): number {
	const claude = Number(env.CLAUDE_PID);
	return Number.isInteger(claude) && claude > 0 ? claude : process.ppid;
}
