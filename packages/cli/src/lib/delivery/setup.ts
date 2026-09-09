import { spawn } from "node:child_process";
import {
	chmodSync,
	closeSync,
	existsSync,
	ftruncateSync,
	mkdirSync,
	openSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { requireNativeId } from "../session-context";
import type { Harness } from "../session-types";
import { CLI_DISTRIBUTION } from "../version";
import { configDirectory } from "./database";
import type { Journal } from "./journal";
import { processOutcome } from "./process-identity";
import type { AssignmentRow, ReceiverRow } from "./types";

export function cliInvocation(): [string, ...string[]] {
	return CLI_DISTRIBUTION === "standalone" ? [process.execPath] : [process.execPath, resolve(process.argv[1] ?? "")];
}

export function shellQuote(value: string) {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The harness may start without the installing shell's environment, so the journal directory is pinned. */
export function hookCommand(harness: Harness) {
	const invocation = [...cliInvocation(), "hook", "run", "--harness", harness].map(shellQuote).join(" ");
	return `YELLO_CONFIG_DIR=${shellQuote(resolve(configDirectory()))} exec ${invocation} # yello-native:${harness}`;
}

/** Call with current eligibility facts, without yielding. The worker acquires its own lifetime lock. */
export async function startCodexWorker(
	journal: Journal,
	receiver: ReceiverRow,
	assignment: AssignmentRow | null,
	deadline: number,
) {
	// A detached child inherits the network-blocking sandbox and would hold the endpoint lock without ingesting.
	if (process.env.CODEX_SANDBOX_NETWORK_DISABLED === "1") return null;

	const { id } = receiver;
	// Spawn only for the selected, enabled Codex receiver with a reachable endpoint path.
	if (
		assignment?.state !== "active" ||
		assignment.receiver_id !== id ||
		assignment.revision !== receiver.assignment_revision ||
		assignment.preference !== "auto" ||
		!receiver.enabled ||
		receiver.push_unsupported ||
		receiver.endpoint.harness !== "codex" ||
		!receiver.endpoint.socketPath ||
		!existsSync(receiver.endpoint.socketPath)
	)
		return null;

	const lock = journal.endpointLock(receiver.endpoint_key, deadline);
	// A live or unverifiable worker already owns supervision for this endpoint.
	if (lock?.role === "worker" && processOutcome(lock.pid, lock.process_start) !== "dead") return null;

	const directory = join(configDirectory(), "delivery");
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const logPath = join(directory, `${id}.log`);
	const log = openSync(logPath, "a", 0o600);
	ftruncateSync(log, 0);
	chmodSync(logPath, 0o600);
	try {
		const [command, ...args] = cliInvocation();
		const child = spawn(command, [...args, "delivery", "run", "--receiver", id], {
			detached: true,
			stdio: ["ignore", log, log],
			env: { ...process.env, YELLO_CONFIG_DIR: resolve(configDirectory()) },
		});
		await new Promise<void>((resolve, reject) => {
			child.once("spawn", resolve);
			child.once("error", reject);
		});
		child.unref();
		return { pid: child.pid, logPath };
	} finally {
		closeSync(log);
	}
}

/** The binding registry supplies the server, including after Claude /clear. */
export function claudeConfiguration(receiver: ReceiverRow, write = true) {
	if (receiver.endpoint.harness !== "claude") return null;
	const sessionId = requireNativeId(receiver.endpoint.sessionId);
	const directory = join(resolve(configDirectory()), "delivery", "claude");
	const configPath = join(directory, `${sessionId}.json`);
	const [command, ...args] = cliInvocation();
	if (write) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		chmodSync(directory, 0o700);
		const temporary = `${configPath}.${crypto.randomUUID()}.tmp`;
		try {
			writeFileSync(
				temporary,
				`${JSON.stringify(
					{
						mcpServers: {
							yello: {
								type: "stdio",
								command,
								args: [...args, "hook", "channel"],
								env: { YELLO_CONFIG_DIR: resolve(configDirectory()) },
							},
						},
					},
					null,
					2,
				)}\n`,
				{ mode: 0o600, flag: "wx" },
			);
			renameSync(temporary, configPath);
		} finally {
			rmSync(temporary, { force: true });
		}
	}
	const resumeCommand = [
		"claude",
		"--resume",
		sessionId,
		"--mcp-config",
		configPath,
		"--dangerously-load-development-channels",
		"server:yello",
	]
		.map(shellQuote)
		.join(" ");
	return { configPath, resumeCommand };
}
