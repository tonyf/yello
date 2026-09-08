import { EXPLICIT_SESSION_KEY_MAX_SCALARS, NATIVE_SESSION_ID_PATTERN } from "./delivery/constants";
import { processIdentity } from "./delivery/process-identity";
import { CliError } from "./json-output";
import type { Harness, HarnessInstance, HookInput, SessionContext } from "./session-types";

export type { SessionContext } from "./session-types";

export function requireNativeId(value: unknown): string {
	if (typeof value !== "string" || !NATIVE_SESSION_ID_PATTERN.test(value))
		throw new CliError("A valid native session or agent ID is required.", "invalid_session_context");
	return value;
}

export function codexContext(sessionId: string): SessionContext {
	return { key: `codex:${requireNativeId(sessionId)}`, harness: "codex", sessionId };
}

export function claudeContext(sessionId: string): SessionContext {
	return { key: `claude:${requireNativeId(sessionId)}`, harness: "claude", sessionId };
}

export function requireExplicitKey(value: string): string {
	const scalars = Array.from(value);
	// Reject lone surrogates as well as control characters. Length counts Unicode scalar values.
	if (
		!scalars.length ||
		scalars.length > EXPLICIT_SESSION_KEY_MAX_SCALARS ||
		value.trim() !== value ||
		scalars.some((scalar) => {
			const point = scalar.codePointAt(0) ?? 0;
			return point < 32 || (point >= 127 && point <= 159) || (point >= 0xd800 && point <= 0xdfff);
		})
	)
		throw new CliError(
			`Session keys require 1–${EXPLICIT_SESSION_KEY_MAX_SCALARS} Unicode characters without controls or surrounding whitespace.`,
			"invalid_session_context",
		);
	return value;
}

export function resolveSessionContext(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): SessionContext {
	// An explicit flag bypasses conflicting environment, but never bypasses validation.
	if (explicit !== undefined)
		return { key: `explicit:${requireExplicitKey(explicit)}`, harness: "standalone", source: "flag" };

	const { CODEX_THREAD_ID: codex, CLAUDE_CODE_SESSION_ID: claude, YELLO_AGENT_SESSION: alias } = env;
	// Conflicting harness identities cannot safely share an assignment.
	if ((alias && (codex || claude)) || (codex && claude))
		throw new CliError(
			"Conflicting session variables are set. Clear the variables for other harnesses.",
			"session_context_conflict",
		);

	// Native Codex selectors retain their namespace for route ownership.
	if (codex) return codexContext(codex);

	// Claude selectors must not resolve into a Codex assignment.
	if (claude) return claudeContext(claude);

	// Standalone aliases have no native receiver or automatic delivery.
	if (alias) return { key: `explicit:${requireExplicitKey(alias)}`, harness: "standalone", source: "environment" };

	// Commands require a reproducible context instead of an implicit fallback.
	throw new CliError(
		"No agent context was detected. Use --session or run inside Codex or Claude Code.",
		"session_context_required",
	);
}

export function resolveHookContext(harness: Harness, input: HookInput): SessionContext {
	const { hook_event_name: event, session_id: session, agent_id: agent } = input;
	if (!["SessionStart", "UserPromptSubmit", "Stop", "SubagentStart", "SubagentStop"].includes(String(event)))
		throw new CliError("Unsupported hook event.", "invalid_session_context");

	const sessionId = requireNativeId(session);
	// Claude subagents share the parent session's receiver.
	if (harness === "claude") return claudeContext(sessionId);
	return codexContext(event === "SubagentStart" || event === "SubagentStop" ? requireNativeId(agent) : sessionId);
}

/** Missing CLAUDE_PID cannot silently bind the hook to an unrelated parent. */
export function captureHarnessInstance(env: Record<string, string | undefined> = process.env): HarnessInstance | null {
	const pid = Number(env.CLAUDE_PID);
	if (!Number.isSafeInteger(pid) || pid <= 0) return null;
	try {
		const processStart = processIdentity(pid);
		return processStart ? { pid, processStart } : null;
	} catch {
		return null;
	}
}
