import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";
import { requestDelay, requestScope } from "@/lib/request";
import type { SessionContext } from "@/lib/session-context";
import { expireEndedAgent } from "./archive-agent";
import { startupLease } from "./identity";
import { readRegistration } from "./registration";
import { drainedMarker } from "./registration-file";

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
 * hook returns, and a signed request landing after expiry would reactivate the
 * runtime. The channel marks the drain complete; a channel that exited or died
 * has nothing left in flight either.
 */
async function awaitSessionDrain(registrationPath: string, endedGeneration: string, signal: AbortSignal) {
	const marker = drainedMarker(registrationPath, endedGeneration);

	while (!signal.aborted) {
		if (existsSync(marker)) {
			rmSync(marker, { force: true });

			return;
		}

		if (!existsSync(registrationPath)) return;

		try {
			const pid = readRegistration(registrationPath).connectorPid;

			if (pid) process.kill(pid, 0);
		} catch (error) {
			// A vanished connector process has finished; a torn read is retried.
			if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
		}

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

		// Markers the worker never consumed (a timed-out wait, a failed spawn) are swept here.
		if (registration)
			for (const name of readdirSync(dirname(registration)).filter((file) => file.endsWith(".drained"))) {
				const path = join(dirname(registration), name);
				const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;

				if (modified !== undefined && Date.now() - modified > 3_600_000) rmSync(path, { force: true });
			}

		if (registration && endedGeneration)
			await awaitSessionDrain(registration, endedGeneration, AbortSignal.timeout(10000));
		const signal = AbortSignal.timeout(10000);
		await requestScope.run(signal, () => expireEndedAgent(contextKey, endedGeneration)).catch(() => false);
	} finally {
		release();
	}
}
