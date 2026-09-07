import { CliError } from "@/lib/json-output";

export type SessionContext =
	| { key: string; harness: "codex"; sessionId: string; source: "codex" | "integration" }
	| { key: string; harness: "claude"; sessionId: string; agentId?: string; source: "integration" }
	| { key: string; harness: "standalone"; source: "flag" | "environment" };

const nativeId = /^[a-zA-Z0-9_-]{1,128}$/;

export function requireNativeId(value: unknown): string {
	if (typeof value !== "string" || !nativeId.test(value))
		throw new CliError("A valid native session or agent ID is required.", "invalid_session_context");
	return value;
}

export function codexContext(sessionId: string, source: "codex" | "integration" = "codex"): SessionContext {
	return { key: `codex:${requireNativeId(sessionId)}`, harness: "codex", sessionId, source };
}

export function claudeContext(sessionId: string, agentId?: string): SessionContext {
	requireNativeId(sessionId);
	if (agentId !== undefined) requireNativeId(agentId);
	return {
		key: `claude:${sessionId}:${agentId ? `agent:${agentId}` : "main"}`,
		harness: "claude",
		sessionId,
		...(agentId ? { agentId } : {}),
		source: "integration",
	};
}

export function parseNativeContext(key: string): SessionContext {
	const parts = key.split(":");
	if (parts[0] === "codex" && parts.length === 2) return codexContext(parts[1], "integration");
	if (parts[0] === "claude" && parts[2] === "main" && parts.length === 3) return claudeContext(parts[1]);
	if (parts[0] === "claude" && parts[2] === "agent" && parts.length === 4) return claudeContext(parts[1], parts[3]);
	throw new CliError(
		"Native invocation context is invalid. Reinstall the Yello integration.",
		"invalid_session_context",
	);
}

function standalone(value: string, source: "flag" | "environment"): SessionContext {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters in user-provided context keys.
	if (value.length > 256 || /[\x00-\x1f\x7f]/.test(value))
		throw new CliError(
			"Use a unique session name without control characters (up to 256 characters).",
			"invalid_session_context",
		);
	return { key: `explicit:${value}`, harness: "standalone", source };
}

function stampedContext(stamp: string, codex?: string, claude?: string, alias?: string): SessionContext {
	const context = parseNativeContext(stamp);
	if (
		context.harness === "standalone" ||
		(context.harness === "codex" ? context.sessionId !== codex : context.sessionId !== claude)
	)
		throw new CliError(
			"Native invocation context does not match this session. Reconnect the Yello integration.",
			"session_context_conflict",
		);
	if (alias)
		throw new CliError(
			"An inherited YELLO_AGENT_SESSION conflicts with native context. Select the identity with agent use.",
			"session_context_conflict",
		);
	return context;
}

/** Native integrations stamp every invocation; inherited authentication aliases must not select sibling agents. */
export function resolveSessionContext(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): SessionContext {
	// Explicit command flags also identify existing registration/recovery workflows.
	if (explicit?.trim()) return standalone(explicit.trim(), "flag");
	const stamped = env.YELLO_NATIVE_CONTEXT?.trim();
	const codex = env.CODEX_THREAD_ID?.trim();
	const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
	const alias = env.YELLO_AGENT_SESSION?.trim();
	if (stamped) return stampedContext(stamped, codex, claude, alias);
	if ((codex && claude) || (alias && (codex || claude)))
		throw new CliError(
			"Inherited session variables are ambiguous. Use the native Yello integration or an explicit standalone session.",
			"session_context_conflict",
		);
	if (codex) return codexContext(codex);
	if (claude)
		throw new CliError(
			"Claude requires the Yello context hook to distinguish the main agent from its subagents. Run yello native install --harness claude.",
			"session_integration_required",
		);
	if (alias) return standalone(alias, "environment");
	throw new CliError(
		"No agent context was detected. Use a native Yello integration or set a unique YELLO_AGENT_SESSION for standalone commands.",
		"session_context_required",
	);
}

export function supportsAutomaticDelivery(context: SessionContext): boolean {
	return context.harness === "codex" || (context.harness === "claude" && !context.agentId);
}
