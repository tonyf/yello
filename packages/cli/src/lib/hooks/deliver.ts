import { existsSync } from "node:fs";
import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { getServerUrl } from "@/lib/runtime";
import type { SessionContext } from "@/lib/session-context";
import { attachSelectedSession } from "./attachment-service";
import { readSupervisor, supervisorIsLive } from "./codex-supervisor-state";
import { nativeTransport } from "./connector-delivery";
import { type NativeRegistration, readRegistration, verifyRegistration } from "./registration";

const Drained = z.object({ presentations: z.array(z.string()) });

/**
 * Only fallback delivery uses Codex turn boundaries. Native push connectors own their recovery;
 * a dead fallback connector is replaced through the saved selection.
 */
export async function hookDelivery(context: SessionContext, explicitSocket: string | undefined, signal: AbortSignal) {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const assignment = storage.getAssignment(context.key);

	if (!assignment || assignment.cleared) return [];
	const attachment = storage.getNativeAttachment(context.key);
	const supervisor = attachment ? readSupervisor(attachment.connection.registration) : undefined;

	// Worker registrations disappear and rotate during restart; the supervisor retains the native route.
	if (
		supervisor &&
		supervisor.contextKey === context.key &&
		supervisor.serverUrl === serverUrl &&
		(explicitSocket === undefined || supervisor.nativeSocket === explicitSocket) &&
		(supervisor.nativeSocket || supervisor.desktopSocket) &&
		supervisorIsLive(supervisor)
	)
		return [];

	let registration = await turnRegistration(storage, context, serverUrl);

	if (!registration && (await reattach(context, explicitSocket, signal)))
		registration = await turnRegistration(storage, context, serverUrl);

	if (!registration || nativeTransport(registration) !== "hooks") return [];

	const response = await fetch("http://localhost/drain", {
		unix: registration.socket,
		method: "POST",
		headers: { authorization: `Bearer ${registration.token}`, "content-type": "application/json" },
		body: JSON.stringify({
			generation: registration.generation,
			contextKey: context.key,
			serverUrl: registration.serverUrl,
		}),
		signal,
	});

	if (!response.ok) throw new CliError("The Yello connector rejected the drain request.", "native_request_failed");

	return Drained.parse(await response.json()).presentations;
}

/** Codex ends the session; the connector for this thread has no further turns to serve. */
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
		}),
		signal,
	});

	return response.ok;
}

async function turnRegistration(
	storage: FileAgentStorage,
	context: SessionContext,
	serverUrl: string,
): Promise<NativeRegistration | undefined> {
	const attachment = storage.getNativeAttachment(context.key);

	if (!attachment || !existsSync(attachment.connection.registration)) return undefined;

	try {
		const registration = readRegistration(attachment.connection.registration);

		if (
			registration.generation !== attachment.connection.generation ||
			registration.contextKey !== context.key ||
			registration.serverUrl !== serverUrl ||
			registration.via !== "codex"
		)
			return undefined;

		// The saved native route is enough to skip this hook, even while its supervisor reconnects.
		if (nativeTransport(registration) === "hooks") await verifyRegistration(registration, context.key, serverUrl);

		return registration;
	} catch {
		return undefined;
	}
}

/** Reattachment is bounded so a slow host never delays the turn boundary for long. */
async function reattach(context: SessionContext, explicitSocket: string | undefined, signal: AbortSignal) {
	const bounded = AbortSignal.any([signal, AbortSignal.timeout(6000)]);

	try {
		const attached = await requestScope.run(bounded, () =>
			attachSelectedSession(context, explicitSocket, bounded, { question: "defer" }),
		);

		return attached !== undefined && ["ready", "pending"].includes(attached.state);
	} catch (error) {
		if (error instanceof CliError && error.code === "assignment_changed") return false;
		throw error;
	}
}
