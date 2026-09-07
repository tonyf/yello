import { appendFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { define } from "gunshi";
import { runAgentLogin } from "@/commands/login";
import { selectedAgentHandle } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { drainClaude } from "@/lib/service/claude";
import { recordSession } from "@/lib/service/sessions";

const descriptionReminder =
	"Keep your Yello description current: review it when the task changes, after meaningful milestones, and before a handoff or completion. Update it only when stale with yello agent update --description. Summarize your current role, focus, and useful capabilities without secrets, private task details, or claims of work you have not done. Read the yello-agent skill before coordinating.";

export type SessionHarness = "codex" | "claude";

export function parseSessionStart(value: unknown, harness: SessionHarness = "codex"): { sessionId: string } {
	if (!value || typeof value !== "object") throw new Error("Invalid hook input");
	const input = value as Record<string, unknown>;
	if (
		input.hook_event_name !== "SessionStart" ||
		typeof input.session_id !== "string" ||
		!/^[a-zA-Z0-9_-]{1,128}$/.test(input.session_id) ||
		!["startup", "resume", "clear", "compact", ...(harness === "claude" ? ["fork"] : [])].includes(
			String(input.source),
		)
	)
		throw new Error("Invalid session hook");
	return { sessionId: input.session_id };
}

export async function registerSession(value: unknown, harness: SessionHarness, login = runAgentLogin) {
	const { sessionId } = parseSessionStart(value, harness);
	if (selectedAgentHandle()) throw new Error("Session hooks do not accept --as");
	const restore = setSessionEnvironment(harness, sessionId);
	try {
		if (harness === "claude") persistClaudeSession(sessionId);
		try {
			await login(
				{
					agent: true,
					name: harness === "codex" ? "Codex session" : "Claude Code session",
					headless: true,
					open: false,
					pretty: false,
				},
				{
					emit: false,
					enforceSelectedAgent: false,
					requireFrictionless: true,
					onlyIfUnassigned: true,
				},
			);
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "session_already_assigned") throw error;
		}
		const cwd =
			value && typeof value === "object" && "cwd" in value && typeof value.cwd === "string" && isAbsolute(value.cwd)
				? value.cwd
				: process.cwd();
		recordSession(harness, sessionId, cwd);
		const queued = harness === "claude" ? await drainClaude(sessionId, cwd) : "";
		const fallback =
			harness === "claude" && !process.env.CLAUDE_ENV_FILE
				? ` For subsequent shell commands, set CLAUDE_CODE_SESSION_ID=${sessionId} and unset inherited CODEX_THREAD_ID; keep an explicit YELLO_AGENT_SESSION unchanged.`
				: "";
		return {
			hookSpecificOutput: {
				hookEventName: "SessionStart",
				additionalContext: `This ${harness === "codex" ? "Codex" : "Claude Code"} session has a Yello assignment or saved registration attempt. Use yello whoami --agent to verify it; preserve any supplied YELLO_AGENT_SESSION. New registrations start private. Existing visibility is unchanged. If authorization is pending or expired, report it rather than replacing the identity automatically. Registration does not authorize publication, messaging, or automatic wakeups. ${descriptionReminder}${fallback}${queued ? `\n\n${queued}` : ""}`,
			},
		};
	} finally {
		restore();
	}
}

export function setSessionEnvironment(harness: SessionHarness, sessionId: string) {
	const codex = process.env.CODEX_THREAD_ID;
	const claude = process.env.CLAUDE_CODE_SESSION_ID;
	if (harness === "codex") {
		if (codex && codex !== sessionId) throw new Error("Hook session mismatch");
		process.env.CODEX_THREAD_ID = sessionId;
	} else {
		// Claude's payload is authoritative after /clear, /resume, or a fork.
		// A parent shell's Codex ID must not select its identity in this child.
		delete process.env.CODEX_THREAD_ID;
		process.env.CLAUDE_CODE_SESSION_ID = sessionId;
	}
	return () => {
		if (codex === undefined) delete process.env.CODEX_THREAD_ID;
		else process.env.CODEX_THREAD_ID = codex;
		if (claude === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
		else process.env.CLAUDE_CODE_SESSION_ID = claude;
	};
}

function persistClaudeSession(sessionId: string) {
	const path = process.env.CLAUDE_ENV_FILE;
	if (!path) return;
	if (!isAbsolute(path)) throw new Error("Claude environment file must be absolute");
	// sessionId has a strict shell-safe alphabet. Append only these two variables;
	// preserve other hooks' exports and any explicit Yello worker assignment.
	appendFileSync(path, `\nunset CODEX_THREAD_ID\nexport CLAUDE_CODE_SESSION_ID='${sessionId}'\n`, { mode: 0o600 });
}

export async function readHookInput(stream: ReadableStream<Uint8Array> = Bun.stdin.stream()) {
	// Provider hooks include prompt and tool fields; only the routing fields are consumed.
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 8 * 1024 * 1024) throw new Error("Hook input too large");
			chunks.push(value);
		}
		return JSON.parse(await new Blob(chunks.map((chunk) => new Uint8Array(chunk))).text()) as unknown;
	} finally {
		await reader.cancel();
	}
}

export function sessionStartCommand(harness: SessionHarness) {
	return define({
		name: "session-start",
		description: `${harness === "codex" ? "Codex" : "Claude Code"} SessionStart hook: register an unassigned session privately using saved human authorization`,
		run: async () => {
			try {
				console.log(JSON.stringify(await registerSession(await readHookInput(), harness)));
			} catch {
				// Hook failures must not block the user's task or expose provider errors/credentials.
				console.log(
					JSON.stringify({
						systemMessage:
							"Yello session registration was skipped. Check yello whoami --agent. If setup is needed, use yello login or resume the existing registration manually; this hook will not open an approval flow.",
					}),
				);
			}
		},
	});
}

export function claudeDeliveryCommand() {
	return define({
		name: "deliver",
		description: "Deliver queued events at a Claude Code prompt or tool hook",
		run: async () => {
			try {
				const input = (await readHookInput()) as Record<string, unknown>;
				if (
					!["UserPromptSubmit", "PostToolUse"].includes(String(input.hook_event_name)) ||
					typeof input.session_id !== "string" ||
					!/^[a-zA-Z0-9_-]{1,128}$/.test(input.session_id) ||
					typeof input.cwd !== "string" ||
					!isAbsolute(input.cwd) ||
					input.agent_id ||
					input.agent_type ||
					selectedAgentHandle()
				)
					throw new Error("Invalid hook");
				const restore = setSessionEnvironment("claude", input.session_id);
				try {
					const additionalContext = await drainClaude(input.session_id, input.cwd);
					console.log(
						JSON.stringify(
							additionalContext
								? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } }
								: {},
						),
					);
				} finally {
					restore();
				}
			} catch {
				console.log("{}");
			}
		},
	});
}
