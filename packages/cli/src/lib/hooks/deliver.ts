import { existsSync } from "node:fs";
import { FileAgentStorage } from "@/lib/agent-storage";
import type { SessionContext } from "@/lib/session-context";
import { readRegistration } from "./registration";

/**
 * The session ended. A Codex connector has no further turns to serve; a Claude
 * connector outlives /clear and interactive /resume, so it only releases this session.
 */
export async function hookSessionEnd(context: SessionContext, signal: AbortSignal) {
	const attachment = new FileAgentStorage().getNativeAttachment(context.key);

	if (!attachment || !existsSync(attachment.connection.registration)) return false;
	const registration = readRegistration(attachment.connection.registration);

	if (registration.contextKey !== context.key || registration.generation !== attachment.connection.generation)
		return false;

	const response = await fetch("http://localhost/close", {
		unix: registration.socket,
		method: "POST",
		headers: { authorization: `Bearer ${registration.token}`, "content-type": "application/json" },
		body: JSON.stringify({
			generation: registration.generation,
			contextKey: registration.contextKey,
			serverUrl: registration.serverUrl,
			sessionEnd: true,
		}),
		signal,
	});

	return response.ok;
}
