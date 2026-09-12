import { CliError } from "./json-output";

export type SessionContext =
	| { key: string; harness: "codex" | "claude"; sessionId: string }
	| { key: string; harness: "standalone"; source: "flag" | "environment" };

let selectedStandaloneSession: string | undefined;

export function selectStandaloneSession(value: string | undefined) {
	selectedStandaloneSession = value;
}

export function standaloneSession() {
	return selectedStandaloneSession;
}

export type SessionAssignment = {
	cleared?: boolean;
	contextKey: string;
	serverUrl: string;
	identityId: string;
	runtimeId: string;
	handle: string;
	revision: string;
};

function explicitContext(value: string, source: "flag" | "environment"): SessionContext {
	const scalars = Array.from(value);

	if (
		!scalars.length ||
		scalars.length > 256 ||
		value.trim() !== value ||
		scalars.some((scalar) => {
			const point = scalar.codePointAt(0) ?? 0;

			return point < 32 || (point >= 127 && point <= 159) || (point >= 0xd800 && point <= 0xdfff);
		})
	)
		throw new CliError(
			"Session keys require 1–256 Unicode characters without controls or surrounding whitespace.",
			"invalid_session_context",
		);

	return { key: `explicit:${value}`, harness: "standalone", source };
}

/** Never choose one native identity by precedence when multiple contexts are present. */
export function resolveSessionContext(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): SessionContext {
	if (explicit !== undefined) return explicitContext(explicit, "flag");
	const { CODEX_THREAD_ID: codex, CLAUDE_CODE_SESSION_ID: claude, YELLO_AGENT_SESSION: alias } = env;

	if ((alias && (codex || claude)) || (codex && claude))
		throw new CliError(
			"Conflicting session variables are set. Clear the variables for other harnesses.",
			"session_context_conflict",
		);
	const native = codex || claude;

	if (native) {
		if (!/^[a-zA-Z0-9_-]{1,128}$/.test(native))
			throw new CliError("A valid native session ID is required.", "invalid_session_context");
		const harness = codex ? "codex" : "claude";

		return { key: `${harness}:${native}`, harness, sessionId: native };
	}

	if (alias) return explicitContext(alias, "environment");
	throw new CliError(
		"No agent context was detected. Use --session or run inside Codex or Claude Code.",
		"session_context_required",
	);
}
