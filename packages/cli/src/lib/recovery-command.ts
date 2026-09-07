import { dirname, resolve } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";

export function credentialConfigDirectory(): string {
	return resolve(dirname(dirname(new FileAgentStorage().file)));
}

function shellWord(value: string): string {
	return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Recovery must target the original credential store and server, even in a new shell. */
export function recoveryCommand(
	args: string[],
	serverUrl: string,
	configDir = credentialConfigDirectory(),
	agentSession?: string,
): string {
	const session =
		agentSession === undefined
			? ""
			: ` CODEX_THREAD_ID= CLAUDE_CODE_SESSION_ID= YELLO_NATIVE_CONTEXT= YELLO_AGENT_SESSION=${shellWord(agentSession)}`;
	return `YELLO_SERVER_URL=${shellWord(serverUrl)} YELLO_CONFIG_DIR=${shellWord(configDir)}${session} yello ${args.map(shellWord).join(" ")}`;
}
