import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export type RunnerKind = "claude" | "codex";
export type ClaudeAgentDefinition = {
	description: string;
	prompt: string;
	tools?: string[];
	model?: string;
};
export type RunnerInput = {
	prompt: string;
	systemPrompt: string | null;
	claudeAgents: Record<string, ClaudeAgentDefinition> | null;
	sessionId: string | null;
	cwd: string;
	extraArgs: string[];
	timeoutMs: number;
	signal: AbortSignal;
};
export type RunnerResult = { text: string; sessionId: string | null };

/**
 * Runner failure whose `summary` is a static, content-free sentence safe for
 * gateway logs. The full `message` may carry runner output that echoes chat
 * content, so only `summary` may be logged.
 */
export class RunnerError extends Error {
	readonly summary: string;

	constructor(summary: string, detail = "") {
		super(`${summary}${detail}`);
		this.name = "RunnerError";
		this.summary = summary;
	}
}

type BunProcess = ReturnType<typeof Bun.spawn>;
const RUNNER_TERMINATION_GRACE_MS = 1_000;

export class RunnerProcessRegistry {
	#processes = new Set<BunProcess>();

	track(process: BunProcess) {
		this.#processes.add(process);
	}

	untrack(process: BunProcess) {
		this.#processes.delete(process);
	}

	async waitForExitOrKill(timeoutMs: number) {
		const processes = [...this.#processes];
		if (processes.length === 0) return;

		const exited = Promise.all(processes.map((process) => process.exited.catch(() => null)));
		const timedOut = await Promise.race([
			exited.then(() => false),
			new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
		]);
		if (!timedOut) return;

		for (const process of processes) {
			try {
				process.kill("SIGKILL");
			} catch {
				/* ignore */
			}
		}
		await Promise.all(processes.map((process) => process.exited.catch(() => null)));
	}
}

export function runnerCommand(kind: RunnerKind) {
	return kind;
}

export function findRunnerBinary(kind: RunnerKind) {
	const command = runnerCommand(kind);
	const bunWithWhich = Bun as typeof Bun & { which?: (command: string) => string | null };
	const bunResult = bunWithWhich.which?.(command);
	if (bunResult) return bunResult;

	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, command);
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			/* keep searching */
		}
	}
	return null;
}

export function assertRunnerAvailable(kind: RunnerKind) {
	const command = runnerCommand(kind);
	if (findRunnerBinary(kind)) return;
	const hint =
		kind === "claude"
			? "Install Claude Code and make `claude` available on PATH."
			: "Install Codex CLI and make `codex` available on PATH.";
	throw new Error(`${command} runner not found. ${hint}`);
}

export function buildClaudeArgs(input: {
	prompt: string;
	sessionId: string | null;
	systemPrompt?: string | null;
	agents?: Record<string, ClaudeAgentDefinition> | null;
	extraArgs?: string[];
}) {
	return [
		"-p",
		"--output-format",
		"json",
		...(input.sessionId ? ["--resume", input.sessionId] : []),
		...(input.systemPrompt ? ["--append-system-prompt", input.systemPrompt] : []),
		...(input.agents ? ["--agents", JSON.stringify(input.agents)] : []),
		...(input.extraArgs ?? []),
		input.prompt,
	];
}

export function parseClaudeOutput(stdout: string, stderr = ""): RunnerResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		throw new RunnerError("Claude runner returned invalid JSON.", formatRunnerTail(stdout, stderr));
	}

	if (!parsed || typeof parsed !== "object") {
		throw new RunnerError("Claude runner returned invalid JSON shape.", formatRunnerTail(stdout, stderr));
	}

	const result = parsed as {
		result?: unknown;
		session_id?: unknown;
		subtype?: unknown;
		is_error?: unknown;
		error?: unknown;
		message?: unknown;
	};
	const subtype = typeof result.subtype === "string" ? result.subtype : "";
	const isError = result.is_error === true || subtype.toLowerCase().includes("error");
	if (isError) {
		const message =
			typeof result.error === "string" ? result.error : typeof result.message === "string" ? result.message : "";
		throw new RunnerError(
			"Claude runner failed.",
			`${message ? ` ${message}` : ""}${formatRunnerTail(stdout, stderr)}`,
		);
	}
	if (typeof result.result !== "string" || !result.result.trim()) {
		throw new RunnerError("Claude runner returned no response text.", formatRunnerTail(stdout, stderr));
	}

	return {
		text: result.result,
		sessionId: typeof result.session_id === "string" ? result.session_id : null,
	};
}

export function buildCodexArgs(input: {
	prompt: string;
	sessionId: string | null;
	systemPrompt?: string | null;
	extraArgs?: string[];
}) {
	// No -C flag: the child is spawned with cwd already set, and `codex exec resume`
	// rejects -C with a usage error that exits 0 (parsed as "no agent message").
	const commonArgs = [
		"--json",
		"--skip-git-repo-check",
		// codex has no system-prompt flag; developer_instructions injects a developer
		// message alongside the default base instructions. The multiline value fails
		// TOML parsing, so codex takes the raw string as a literal.
		...(input.systemPrompt ? ["-c", `developer_instructions=${input.systemPrompt}`] : []),
		...(input.extraArgs ?? []),
		input.prompt,
	];
	if (input.sessionId) return ["exec", "resume", input.sessionId, ...commonArgs];
	return ["exec", ...commonArgs];
}

export function parseCodexOutput(stdout: string, stderr = ""): RunnerResult {
	let threadStartedSessionId: string | null = null;
	let fallbackSessionId: string | null = null;
	let lastAgentMessage: string | null = null;

	for (const line of stdout.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;

		let event: unknown;
		try {
			event = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!event || typeof event !== "object") continue;

		const record = event as {
			type?: unknown;
			thread_id?: unknown;
			session_id?: unknown;
			item?: { type?: unknown; text?: unknown };
		};
		if (record.type === "thread.started" && typeof record.thread_id === "string" && !threadStartedSessionId) {
			threadStartedSessionId = record.thread_id;
		}
		if (!fallbackSessionId) {
			if (typeof record.session_id === "string") fallbackSessionId = record.session_id;
			if (typeof record.thread_id === "string") fallbackSessionId = record.thread_id;
		}
		if (
			record.type === "item.completed" &&
			record.item?.type === "agent_message" &&
			typeof record.item.text === "string"
		) {
			lastAgentMessage = record.item.text;
		}
	}

	if (!lastAgentMessage?.trim()) {
		throw new RunnerError("Codex runner returned no agent message.", formatRunnerTail(stdout, stderr));
	}

	return {
		text: lastAgentMessage,
		sessionId: threadStartedSessionId ?? fallbackSessionId,
	};
}

export async function runRunner(
	kind: RunnerKind,
	input: RunnerInput,
	processRegistry?: RunnerProcessRegistry,
): Promise<RunnerResult> {
	const command = runnerCommand(kind);
	const args =
		kind === "claude"
			? buildClaudeArgs({
					prompt: input.prompt,
					sessionId: input.sessionId,
					systemPrompt: input.systemPrompt,
					agents: input.claudeAgents,
					extraArgs: input.extraArgs,
				})
			: buildCodexArgs({
					prompt: input.prompt,
					sessionId: input.sessionId,
					systemPrompt: input.systemPrompt,
					extraArgs: input.extraArgs,
				});

	const { stdout, stderr, exitCode } = await runRunnerProcess(
		command,
		args,
		{ cwd: input.cwd, timeoutMs: input.timeoutMs, signal: input.signal },
		processRegistry,
	);
	if (exitCode !== 0) {
		throw new RunnerError(`${command} runner exited with code ${exitCode}.`, formatRunnerTail(stdout, stderr));
	}

	const result = kind === "claude" ? parseClaudeOutput(stdout, stderr) : parseCodexOutput(stdout, stderr);
	if (!result.text.trim()) throw new RunnerError(`${command} runner returned no response text.`);
	return {
		text: result.text,
		sessionId: result.sessionId ?? input.sessionId,
	};
}

export async function runRunnerProcess(
	command: string,
	args: string[],
	input: Pick<RunnerInput, "cwd" | "timeoutMs" | "signal">,
	processRegistry?: RunnerProcessRegistry,
) {
	const timeoutSignal = AbortSignal.timeout(input.timeoutMs);
	const combinedSignal = AbortSignal.any([input.signal, timeoutSignal]);
	const child = Bun.spawn([command, ...args], {
		cwd: input.cwd,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		signal: combinedSignal,
		killSignal: "SIGTERM",
	});
	processRegistry?.track(child);

	let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
	const forceKillAfterGrace = () => {
		if (forceKillTimer) return;
		forceKillTimer = setTimeout(() => {
			if (child.exitCode !== null || child.signalCode !== null) return;
			try {
				child.kill("SIGKILL");
			} catch {
				/* the child exited between the status check and signal */
			}
		}, RUNNER_TERMINATION_GRACE_MS);
		forceKillTimer.unref();
	};
	combinedSignal.addEventListener("abort", forceKillAfterGrace, { once: true });
	if (combinedSignal.aborted) forceKillAfterGrace();

	try {
		let output: [string, string, number];
		try {
			output = await Promise.all([
				child.stdout ? new Response(child.stdout).text() : Promise.resolve(""),
				child.stderr ? new Response(child.stderr).text() : Promise.resolve(""),
				child.exited,
			]);
		} catch (error) {
			// A pipe may reject while the child is being terminated. Always reap the
			// subprocess before classifying the cancellation or surfacing the error.
			await child.exited.catch(() => null);
			if (input.signal.aborted) throw new DOMException("Runner cancelled.", "AbortError");
			if (timeoutSignal.aborted) throw runnerTimeoutError(command, input.timeoutMs);
			throw error;
		}
		const [stdout, stderr, exitCode] = output;
		if (input.signal.aborted) throw new DOMException("Runner cancelled.", "AbortError");
		if (timeoutSignal.aborted) throw runnerTimeoutError(command, input.timeoutMs);
		return { stdout, stderr, exitCode };
	} finally {
		combinedSignal.removeEventListener("abort", forceKillAfterGrace);
		if (forceKillTimer) clearTimeout(forceKillTimer);
		processRegistry?.untrack(child);
	}
}

function runnerTimeoutError(command: string, timeoutMs: number) {
	return new RunnerError(`${command} runner timed out after ${Math.ceil(timeoutMs / 1000)}s.`);
}

function formatRunnerTail(stdout: string, stderr: string) {
	const tail = [stdout, stderr]
		.map((value) => value.trim())
		.filter(Boolean)
		.join("\n");
	if (!tail) return "";
	const truncated = tail.length > 4000 ? tail.slice(-4000) : tail;
	return `\n${truncated}`;
}
