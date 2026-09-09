import { dirname, resolve } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";

export function credentialConfigDirectory(): string {
	return resolve(dirname(dirname(new FileAgentStorage().file)));
}

function shellWord(value: string): string {
	return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function standaloneEnvironment(session: string) {
	return { CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: "", YELLO_AGENT_SESSION: session };
}

export function standaloneActivation(session: string) {
	return `export ${Object.entries(standaloneEnvironment(session))
		.map(([key, value]) => `${key}=${shellWord(value)}`)
		.join(" ")}`;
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
			: ` ${Object.entries(standaloneEnvironment(agentSession))
					.map(([key, value]) => `${key}=${shellWord(value)}`)
					.join(" ")}`;
	return `YELLO_SERVER_URL=${shellWord(serverUrl)} YELLO_CONFIG_DIR=${shellWord(configDir)}${session} yello ${args.map(shellWord).join(" ")}`;
}
