import { existsSync } from "node:fs";
import { FileAgentStorage } from "@/lib/agent-storage";
import { requestDelay, requestScope } from "@/lib/request";
import type { SessionContext } from "@/lib/session-context";
import { expireEndedAgent } from "./archive-agent";
import { startupLease } from "./identity";
import { readRegistration, registrationRequest } from "./registration";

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

/**
 * A released Claude channel keeps closing the ended session's delivery after the
 * hook returns. Its last signed request must land before the runtime expires, or
 * that request reactivates it. A channel bound again, or gone, has finished.
 */
async function awaitSessionDrain(registrationPath: string, contextKey: string, signal: AbortSignal) {
	while (!signal.aborted && existsSync(registrationPath)) {
		const registration = readRegistration(registrationPath);

		if (registration.contextKey !== null) return;
		const status = await registrationRequest(registration, "status", contextKey).catch(() => null);

		if (status?.delivery?.phase !== "draining") return;
		await requestDelay(100, signal).catch(() => {});
	}
}

/**
 * The detached worker for an ended Claude session. The startup lease serializes it
 * with a SessionStart resuming the same session, so whichever runs second sees the
 * other's result; the drain and the expiry each have their own deadline.
 */
export async function retireEndedSession(contextKey: string, endedGeneration: string | null) {
	const release = await startupLease(contextKey, AbortSignal.timeout(10000)).catch(() => undefined);

	if (!release) return;

	try {
		const registration = new FileAgentStorage().getNativeAttachment(contextKey)?.connection.registration;

		if (registration) await awaitSessionDrain(registration, contextKey, AbortSignal.timeout(10000));
		const signal = AbortSignal.timeout(10000);
		await requestScope.run(signal, () => expireEndedAgent(contextKey, endedGeneration)).catch(() => false);
	} finally {
		release();
	}
}
