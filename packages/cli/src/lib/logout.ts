import { type RemoteRevocation, revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage } from "@/lib/agent-storage";
import { cancelProvisioning } from "@/lib/assigned-agent";
import { SESSION_COMMAND_BUDGET_MS, TICK_BUSY_MS, TICK_IDLE_MS } from "@/lib/delivery/constants";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { Journal } from "@/lib/delivery/journal";
import { processOutcome } from "@/lib/delivery/process-identity";
import { dim, green } from "@/lib/format";
import { createHumanAuthClient } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { resolveAgentTarget } from "@/lib/identity";
import { CliError, printDocument, success } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";
import { assignedAuthTarget } from "@/lib/session-auth";
import { changeReceiverPreference } from "@/lib/session-service";

type HumanRemoteRevocation = { status: "confirmed" } | { status: "failed"; error: { message: string; code?: string } };

async function revokeHumanRemote(
	storage: FileHumanCredentialStorage,
	serverUrl: string,
): Promise<HumanRemoteRevocation> {
	try {
		const result = await createHumanAuthClient(storage, serverUrl).signOut();
		if (!result.error) return { status: "confirmed" };
		return {
			status: "failed",
			error: {
				message: result.error.message ?? "Human session revocation failed.",
				...(result.error.code ? { code: result.error.code } : {}),
			},
		};
	} catch (error) {
		return {
			status: "failed",
			error: { message: error instanceof Error ? error.message : String(error) },
		};
	}
}

export async function runHumanLogout(pretty: boolean): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileHumanCredentialStorage();
	if (!storage.get(serverUrl)) {
		const data = { identity: "human" as const, loggedOut: false, reason: "not_authenticated" };
		if (pretty) console.log("No human authorization is saved.");
		else printDocument(success("logout", data, { serverUrl }));
		return;
	}

	let remoteRevocation: HumanRemoteRevocation;
	try {
		remoteRevocation = await revokeHumanRemote(storage, serverUrl);
	} finally {
		storage.delete(serverUrl);
	}

	const data = { identity: "human" as const, loggedOut: true, remoteRevocation };
	if (pretty) {
		console.log(`${green("✓")} Human session cleared.`);
		console.log(
			remoteRevocation.status === "confirmed"
				? dim("Remote revocation confirmed.")
				: dim(`Remote revocation failed: ${remoteRevocation.error.message}`),
		);
	} else {
		printDocument(success("logout", data, { serverUrl }));
	}
}

async function logoutProvisioning(
	storage: FileAgentStorage,
	serverUrl: string,
	key: string,
	pretty: boolean,
): Promise<void> {
	const data = await cancelProvisioning(storage, serverUrl, key);
	if (pretty) printAgentLogout(data.remoteRevocation);
	else printDocument(success("logout", data, { serverUrl }));
}

export async function runAgentLogout(pretty: boolean): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const target = assignedAuthTarget(resolveAgentTarget(), serverUrl, storage);
	const release = acquireLoginLease(target.key, serverUrl);
	try {
		await logoutAgentTarget(storage, serverUrl, target, pretty);
	} finally {
		release();
	}
}

async function logoutAgentTarget(
	storage: FileAgentStorage,
	serverUrl: string,
	target: ReturnType<typeof resolveAgentTarget>,
	pretty: boolean,
): Promise<void> {
	if (target.kind === "agent-session" && storage.getProvisioning(target.key, serverUrl)) {
		await logoutProvisioning(storage, serverUrl, target.key, pretty);
		return;
	}
	const binding = storage.getBinding(target, serverUrl);
	const identity = target.kind === "named-agent" ? { handle: target.selected.handle } : {};
	if (!binding) {
		const data = {
			identity: "agent" as const,
			...identity,
			loggedOut: false,
			reason: "not_authenticated",
		};
		if (pretty)
			console.log(
				target.kind === "named-agent"
					? `No authorization is saved for ${target.selected.handle}.`
					: "No agent authorization is saved.",
			);
		else printDocument(success("logout", data, { serverUrl }));
		return;
	}

	await pauseAutomaticReceivers(serverUrl, binding.agentId);

	let remoteRevocation: RemoteRevocation;
	try {
		remoteRevocation = await revokeRemote(storage, binding.agentId);
	} finally {
		try {
			await storage.deleteAgentConnection(binding.agentId);
		} finally {
			storage.deleteBinding(target, serverUrl, binding.agentId);
		}
	}

	const data = {
		identity: "agent" as const,
		...identity,
		loggedOut: true,
		remoteRevocation,
	};
	if (pretty) printAgentLogout(remoteRevocation);
	else printDocument(success("logout", data, { serverUrl }));
}

/**
 * A live receiver's stream and native connection never re-read the deleted credentials, so every
 * automatic assignment of the runtime, in any context, is paused before revocation.
 */
async function pauseAutomaticReceivers(serverUrl: string, runtimeId: string): Promise<void> {
	const database = DeliveryDatabase.open({ mode: "read" });
	let automatic: Array<{ receiverId: string; contextKey: string }> = [];
	try {
		automatic = new Journal(database)
			.statusInputs(performance.now() + SESSION_COMMAND_BUDGET_MS)
			.flatMap(({ assignment }) =>
				assignment?.receiver_id &&
				assignment.server_url === serverUrl &&
				assignment.runtime_id === runtimeId &&
				assignment.preference === "auto"
					? [{ receiverId: assignment.receiver_id, contextKey: assignment.context_key }]
					: [],
			);
	} finally {
		database.close();
	}
	for (const { receiverId, contextKey } of automatic) await changeReceiverPreference(receiverId, "paused", contextKey);

	// Pausing keeps in-flight replies valid, so revocation waits for their locks within the command
	// budget; each poll reads under its own short bound.
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	while (automatic.length > 0) {
		if (performance.now() >= deadline)
			throw new CliError("A reply is still in progress for this runtime.", "reply_in_progress");
		const reads = DeliveryDatabase.open({ mode: "read" });
		let inFlight = false;
		try {
			const journal = new Journal(reads);
			inFlight = automatic.some(({ receiverId }) =>
				journal
					.statusInputs(performance.now() + TICK_IDLE_MS, { receiverId })
					.some(({ replyLocks }) =>
						replyLocks.some((lock) => processOutcome(lock.pid, lock.process_start) !== "dead"),
					),
			);
		} finally {
			reads.close();
		}
		if (!inFlight) return;
		await Bun.sleep(TICK_BUSY_MS);
	}
}

function printAgentLogout(remoteRevocation: RemoteRevocation): void {
	console.log(`${green("✓")} Agent session cleared.`);
	if (remoteRevocation.status === "confirmed") console.log(dim("Remote revocation confirmed."));
	else if (remoteRevocation.status === "failed")
		console.log(dim(`Remote revocation failed: ${remoteRevocation.error?.message ?? "unknown error"}`));
	else console.log(dim("Remote revocation was unavailable because its saved credentials were incomplete."));
}
