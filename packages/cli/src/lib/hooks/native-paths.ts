import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { nativeDirectory } from "@/lib/paths";

/** Claude Code starts one channel process per Claude process, so the host PID identifies the channel. */
export function claudeRegistrationPath(hostPid: number) {
	return join(nativeDirectory(), "claude", `${hostPid}.json`);
}

/** The SessionStart hook publishes its session here so a channel that starts later can bind itself. */
export function claudeHostRecordPath(hostPid: number) {
	return join(nativeDirectory(), "claude", "hosts", `${hostPid}.json`);
}

const ClaudeHostRecord = z.object({ version: z.literal(1), contextKey: z.string().min(1), updatedAt: z.string() });

export function writeClaudeHostRecord(path: string, contextKey: string) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${crypto.randomUUID()}.tmp`;

	try {
		writeFileSync(temporary, JSON.stringify({ version: 1, contextKey, updatedAt: new Date().toISOString() }), {
			mode: 0o600,
			flag: "wx",
		});
		renameSync(temporary, path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
}

export function readClaudeHostRecord(path: string) {
	if (!existsSync(path)) return null;
	const stat = lstatSync(path);

	if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > 8192) return null;
	const parsed = ClaudeHostRecord.safeParse(JSON.parse(readFileSync(path, "utf8")));

	return parsed.success ? parsed.data : null;
}

/** Claude Code exports its own PID to hook and Bash subprocesses (2.1.214+). */
export function claudeHostPid(env: Record<string, string | undefined> = process.env) {
	const pid = Number(env.CLAUDE_PID);

	if (!Number.isInteger(pid) || pid <= 1)
		throw new CliError(
			"Claude Code 2.1.214 or newer exposes CLAUDE_PID to hooks. Upgrade Claude Code.",
			"native_configuration_required",
		);

	return pid;
}

/** Codex thread IDs are unique, and one connector serves each thread. */
export function codexRegistrationPath(threadId: string) {
	return join(nativeDirectory(), "codex", `${threadId}.json`);
}

/** One extension-owned connector serves each pi session. */
export function piRegistrationPath(sessionId: string) {
	return join(nativeDirectory(), "pi", `${sessionId}.json`);
}

/** One plugin-owned connector serves each Hermes terminal session. */
export function hermesRegistrationPath(sessionId: string) {
	return join(nativeDirectory(), "hermes", `${sessionId}.json`);
}

/** The interactive Codex CLI attaches to a running app-server daemon at this control socket. */
export function codexDaemonSocket(env: Record<string, string | undefined> = process.env) {
	return join(env.CODEX_HOME ?? join(homedir(), ".codex"), "app-server-control", "app-server-control.sock");
}

/** Desktop coordinates the tasks already owned by its windows through this private router. */
export function codexDesktopSocket(env: Record<string, string | undefined> = process.env) {
	return join(env.CODEX_HOME ?? join(homedir(), ".codex"), "ipc", "ipc.sock");
}
