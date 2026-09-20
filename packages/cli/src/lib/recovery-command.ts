import { shellWord } from "./current-cli";

export function standaloneEnvironment(session: string) {
	return {
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
		PI_SESSION_ID: "",
		HERMES_SESSION_ID: "",
		YELLO_AGENT_SESSION: session,
	};
}

export function standaloneActivation(session: string) {
	return `export ${Object.entries(standaloneEnvironment(session))
		.map(([key, value]) => `${key}=${shellWord(value)}`)
		.join(" ")}`;
}
