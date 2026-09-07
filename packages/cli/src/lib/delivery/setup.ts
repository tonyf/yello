import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, openSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLI_DISTRIBUTION } from "@/lib/version";
import { DeliveryFailure } from "./errors";
import { deliveryDirectory } from "./runtime";
import type { Receiver } from "./types";

export function cliInvocation() {
	return CLI_DISTRIBUTION === "standalone" ? [process.execPath] : [process.execPath, resolve(process.argv[1])];
}
export function shellQuote(value: string) {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

export async function startCodexWorker(id: string) {
	const logPath = join(deliveryDirectory(), `${id}.log`);
	const log = openSync(logPath, "a", 0o600);
	chmodSync(logPath, 0o600);
	try {
		const [command, ...args] = cliInvocation();
		const child = spawn(command, [...args, "delivery", "run", "--receiver", id], {
			detached: true,
			stdio: ["ignore", log, log],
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

export function claudeConfiguration(receiver: Receiver, write = true) {
	if (receiver.endpoint.harness !== "claude")
		throw new DeliveryFailure("Expected a Claude receiver.", "receiver_harness_mismatch", "stop");
	const serverKey = createHash("sha256").update(receiver.serverUrl).digest("hex").slice(0, 16);
	const path = join(deliveryDirectory(), `claude-session-${serverKey}.mcp.json`);
	const [command, ...args] = cliInvocation();
	const config = {
		mcpServers: {
			yello: {
				type: "stdio",
				command,
				args: [...args, "native", "channel"],
				env: { YELLO_CONFIG_DIR: resolve(deliveryDirectory(), ".."), YELLO_SERVER_URL: receiver.serverUrl },
			},
		},
	};
	if (write) {
		const temporary = `${path}.${crypto.randomUUID()}.tmp`;
		writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		renameSync(temporary, path);
	}
	return {
		configPath: path,
		resumeCommand: [
			"claude",
			"--resume",
			receiver.endpoint.sessionId,
			"--mcp-config",
			path,
			"--dangerously-load-development-channels",
			"server:yello",
		]
			.map(shellQuote)
			.join(" "),
	};
}
