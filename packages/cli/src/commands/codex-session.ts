import type { runAgentLogin } from "@/commands/login";
import { registerSession, sessionStartCommand } from "@/lib/session-hook";

export { parseSessionStart } from "@/lib/session-hook";
export const registerCodexSession = (value: unknown, login?: typeof runAgentLogin) =>
	registerSession(value, "codex", login);
export const sessionStart = sessionStartCommand("codex");
