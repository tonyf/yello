import { spawn } from "node:child_process";
import { chmodSync, closeSync, openSync, writeFileSync } from "node:fs";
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

export function claudeConfiguration(receiver: Receiver) {
	if (receiver.endpoint.harness !== "claude")
		throw new DeliveryFailure("Expected a Claude receiver.", "receiver_harness_mismatch", "stop");
	const path = join(deliveryDirectory(), `${receiver.id}.mcp.json`);
	const [command, ...args] = cliInvocation();
	const config = {
		mcpServers: {
			yello: {
				type: "stdio",
				command,
				args: [...args, "delivery", "channel", "--receiver", receiver.id],
				env: { YELLO_CONFIG_DIR: resolve(deliveryDirectory(), "..") },
			},
		},
	};
	writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
	chmodSync(path, 0o600);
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
