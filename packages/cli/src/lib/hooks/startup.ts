import { FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";
import type { SessionContext } from "@/lib/session-context";
import { attachSelectedSession } from "./attachment-service";
import { connectionFor } from "./host-connection";
import { inspectStartup, startIdentity, startupLease, verifyStartupIdentity } from "./identity";
import type { HookHost } from "./input";
import { type StartupResult, startupFailure } from "./output";
import { closeRegistration } from "./registration";

export { hookOutput } from "./output";

export async function sessionStartup(
	context: SessionContext,
	via: HookHost,
	nativeSocket: string | undefined,
	signal: AbortSignal,
	cwd = process.cwd(),
): Promise<StartupResult> {
	let release: (() => void) | undefined;
	let record: StartupRecord | null = null;
	let connection: Awaited<ReturnType<typeof connectionFor>> | undefined;
	let bound = false;
	let verified = false;
	try {
		assertNativeDeliveryPlatform();
		const serverUrl = getServerUrl();
		const storage = new FileAgentStorage();
		release = await startupLease(context.key, signal);
		const inspected = inspectStartup(storage, context.key, serverUrl);
		if (inspected.skipped) return await attachExistingSelection(storage, context, nativeSocket, signal);
		record = inspected.record;
		if (!record && !new FileHumanCredentialStorage().get(serverUrl))
			throw new CliError("Run yello login, then start or resume this thread.", "missing_human_session");
		connection = await connectionFor(context, via, serverUrl, record, nativeSocket, signal);
		record = await startIdentity(
			storage,
			context,
			serverUrl,
			record,
			{
				registration: connection.path,
				generation: connection.registration.generation,
			},
			cwd,
		);
		verified = true;
		const result = await attachSelectedSession(context, nativeSocket, signal, { question: "defer", connection });
		if (!result) throw new CliError("Native attachment is unavailable.", "native_binding_mismatch");
		if (!["ready", "pending"].includes(result.state))
			throw new CliError("Native identity binding was not accepted.", "native_binding_mismatch");
		const profile = await verifyStartupIdentity(storage, record);
		const askSharing = Boolean(record.directory && !record.directory.sharing && !record.sharingQuestionOffered);
		if (askSharing && record.assignmentRevision)
			storage.markSharingQuestionOffered(context.key, record.assignmentRevision);
		// Record the offer only after all startup verification has succeeded. Keep
		// the returned revision current so the question's answer can be applied.
		if (result.askDelivery) {
			const preference = storage.updateDeliveryPreference(
				{ contextKey: context.key, serverUrl, profileId: profile.id },
				result.delivery.assignmentRevision,
				result.delivery.revision,
				{ selection: result.delivery.selection, paused: result.delivery.paused, questionOffered: true },
			);
			result.delivery.revision = preference.revision;
		}
		bound = true;
		return {
			...result,
			state: result.state,
			handle: record.identity?.handle,
			serverUrl,
			visibility: profile.visibility,
			directory: record.directory?.path,
			askSharing,
		};
	} catch (error) {
		return startupFailure(error, signal, verified ? record : null);
	} finally {
		if (connection?.owned && !bound) await closeRegistration(connection.registration).catch(() => {});
		release?.();
	}
}

async function attachExistingSelection(
	storage: FileAgentStorage,
	context: SessionContext,
	nativeSocket: string | undefined,
	signal: AbortSignal,
): Promise<StartupResult> {
	if (storage.getAssignment(context.key)?.cleared)
		return { state: "skipped", action: "This thread's cleared identity selection is preserved." };
	return (
		(await attachSelectedSession(context, nativeSocket, signal)) ?? {
			state: "skipped",
			action: "This session's explicit identity selection is preserved.",
		}
	);
}
