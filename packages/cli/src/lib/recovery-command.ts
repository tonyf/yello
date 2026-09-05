import { dirname, resolve } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";

export function credentialConfigDirectory(): string {
	return resolve(dirname(dirname(new FileAgentStorage().file)));
}

function shellWord(value: string): string {
	return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Recovery must target the original credential store and server, even in a new shell. */
export function recoveryCommand(args: string[], serverUrl: string, configDir = credentialConfigDirectory()): string {
	return `YELLO_SERVER_URL=${shellWord(serverUrl)} YELLO_CONFIG_DIR=${shellWord(configDir)} yello ${args.map(shellWord).join(" ")}`;
}
