import { FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import { cliCommand } from "@/lib/current-cli";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { getServerUrl, requireAgentRuntime } from "@/lib/runtime";
import type { SessionContext } from "@/lib/session-context";
import { attachSelectedSession } from "./attachment-service";
import { connectionFor } from "./host-connection";
import { inspectStartup, startIdentity, startupLease, verifyStartupIdentity } from "./identity";
import type { HookHost } from "./input";
import { type StartupResult, startupFailure } from "./output";
import { collectPeerBriefing, peerBriefingSignal, unavailablePeerBriefing } from "./peer-briefing";
import { closeRegistration } from "./registration";
import { inspectStartupStatus } from "./startup-status";

export { hookOutput } from "./output";

export async function sessionStartup(
	context: SessionContext,
	via: HookHost,
	nativeSocket: string | undefined,
	signal: AbortSignal,
	cwd = process.cwd(),
): Promise<StartupResult> {
	const result = await initializeSession(context, via, nativeSocket, signal, cwd);

	if (result.state !== "ready" && result.state !== "pending") return result;

	// Discovery runs after successful setup: its deadline cannot undo a bound identity or delivery.
	try {
		const peers = await requestScope.run(peerBriefingSignal(signal), async () => {
			const runtime = await requireAgentRuntime({}, { kind: "agent-session", key: context.key, source: "hook" });

			try {
				if (runtime.agent.handle !== result.handle || runtime.serverUrl !== result.serverUrl)
					throw new CliError("The startup identity changed during discovery.", "assignment_changed");
				const briefing = await collectPeerBriefing(runtime.api, runtime.agent, signal);
				runtime.assertCurrent();

				return briefing;
			} finally {
				runtime.auth.destroy();
			}
		});

		return { ...result, peers };
	} catch (error) {
		if (
			error instanceof CliError &&
			["assignment_changed", "identity_mismatch", "session_unselected"].includes(error.code)
		)
			return { state: "skipped" };

		return { ...result, peers: unavailablePeerBriefing() };
	}
}

async function initializeSession(
	context: SessionContext,
	via: HookHost,
	nativeSocket: string | undefined,
	signal: AbortSignal,
	cwd: string,
): Promise<StartupResult> {
	let release: (() => void) | undefined;
	let record: StartupRecord | null = null;
	let verified: StartupRecord | null = null;
	const storage = new FileAgentStorage();

	try {
		assertNativeDeliveryPlatform();
		const serverUrl = getServerUrl();
		release = await startupLease(context.key, signal);
		// Record the trusted host folder independently of identity provisioning.
		storage.setSessionDirectory(context.key, serverUrl, cwd);
		const inspected = inspectStartup(storage, context.key, serverUrl);

		if (inspected.skipped) return await attachExistingSelection(storage, context, nativeSocket, signal);
		record = inspected.record;

		if (!record && !new FileHumanCredentialStorage().get(serverUrl))
			throw new CliError(`Run ${cliCommand(["login"])}, then start or resume this thread.`, "missing_human_session");
		// The identity is durable before any host connection is attempted, so a missing
		// channel or daemon leaves a verified identity behind instead of a repeated provisioning.
		record = await startIdentity(storage, context, serverUrl, record, cwd);
		verified = record;
		const connection = await connectionFor(context, via, serverUrl, nativeSocket, signal);
		let bound = false;

		try {
			const result = await attachSelectedSession(context, nativeSocket, signal, { question: "defer", connection });

			if (!result) throw new CliError("Native attachment is unavailable.", "native_binding_mismatch");

			if (!["ready", "pending"].includes(result.state))
				throw new CliError("Native identity binding was not accepted.", "native_binding_mismatch");
			const profile = await verifyStartupIdentity(storage, record);

			// Codex and pi defer setup to relevant user requests; only Claude offers questions during startup.
			const askSharing =
				via === "claude" &&
				Boolean(record.directory && !record.directory.sharing && !record.sharingQuestionOffered);

			const askDelivery = via === "claude" && result.askDelivery;

			const preference = storage.offerStartupQuestions(
				{ contextKey: context.key, serverUrl, profileId: profile.id },
				result.delivery.assignmentRevision,
				{ sharing: askSharing, deliveryRevision: askDelivery ? result.delivery.revision : undefined },
			);

			result.delivery.revision = preference?.revision ?? result.delivery.revision;

			if (record.failure) storage.setStartupFailure(record, undefined);
			bound = true;

			return {
				...result,
				state: result.state,
				handle: record.identity?.handle,
				serverUrl,
				visibility: profile.visibility,
				directory: record.directory?.path,
				askSharing,
				askDelivery,
			};
		} finally {
			if (connection.owned && !bound) await closeRegistration(connection.registration).catch(() => {});
		}
	} catch (error) {
		const result = startupFailure(error, signal, verified);

		return saveStartupFailure(storage, context.key, result, signal, Boolean(release));
	} finally {
		release?.();
	}
}

function saveStartupFailure(
	storage: FileAgentStorage,
	contextKey: string,
	result: StartupResult,
	signal: AbortSignal,
	leased: boolean,
) {
	if (!leased || result.state !== "needs_action") return result;

	try {
		const saved = storage.getStartup(contextKey);

		if (inspectStartupStatus(storage, contextKey)?.failure?.code === "registration_outcome_unknown")
			result = startupFailure(new CliError("", "registration_outcome_unknown"), signal, null);

		if (saved) storage.setStartupFailure(saved, result.failure);
	} catch {
		// A broken store or concurrent selection must not hide the original startup failure.
	}

	return result;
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
		(await attachSelectedSession(context, nativeSocket, signal, {
			question: context.harness === "claude" ? "offer" : "defer",
		})) ?? {
			state: "skipped",
			action: "This session's explicit identity selection is preserved.",
		}
	);
}
