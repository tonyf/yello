import { type RemoteRevocation, revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage } from "@/lib/agent-storage";
import { cancelProvisioning } from "@/lib/assigned-agent";
import { OUTPUT_RESERVE_MS, SESSION_COMMAND_BUDGET_MS, TICK_BUSY_MS, TICK_IDLE_MS } from "@/lib/delivery/constants";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { Journal } from "@/lib/delivery/journal";
import { processOutcome } from "@/lib/delivery/process-identity";
import type { Transition } from "@/lib/delivery/types";
import { dim, green } from "@/lib/format";
import { createHumanAuthClient } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { resolveAgentTarget } from "@/lib/identity";
import { CliError, printDocument, success } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";
import { assignedAuthTarget } from "@/lib/session-auth";
import { enterTransition, recoverTransition } from "@/lib/transitions";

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

	const release = await gateAssignments(serverUrl, binding.agentId);
	let remoteRevocation: RemoteRevocation;
	try {
		remoteRevocation = await revokeRemote(storage, binding.agentId);
	} finally {
		try {
			await storage.deleteAgentConnection(binding.agentId);
		} finally {
			storage.deleteBinding(target, serverUrl, binding.agentId);
			release();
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
 * A live receiver's stream and native connection never re-read the deleted credentials, and a reply
 * stays valid on a paused receiver. Every assignment of the runtime therefore enters a preference
 * transition (paused for automatic ones, otherwise unchanged): it quiesces the owner and refuses new
 * replies until finalization, so waiting for the replies already in flight is race-free.
 */
async function gateAssignments(serverUrl: string, runtimeId: string) {
	// Windows has no native delivery, so there is no assignment to gate and no journal to open.
	if (process.platform === "win32") return () => {};

	const database = DeliveryDatabase.open({ mode: "write" });
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	const journal = new Journal(database);
	const entered: Array<{ contextKey: string; transition: Transition }> = [];
	const release = () => {
		// Finalization runs after the wait may have spent the command budget, so it gets its own.
		const finalizeBy = performance.now() + SESSION_COMMAND_BUDGET_MS;
		try {
			for (const { contextKey, transition } of entered)
				journal.finalize(contextKey, transition.id, transition.sourceRevision, Date.now(), finalizeBy);
		} finally {
			database.close();
		}
	};
	try {
		// Every receiver row carries its context's current assignment; only the selected one is gated.
		const receivers = journal
			.statusInputs(deadline)
			.filter(
				({ assignment, receiver }) =>
					assignment?.receiver_id === receiver.id &&
					assignment.server_url === serverUrl &&
					assignment.runtime_id === runtimeId,
			)
			.map(({ receiver }) => receiver);
		for (const receiver of receivers) {
			const current = recoverTransition(journal, receiver.context_key, deadline);
			if (current?.receiver_id !== receiver.id) throw new CliError("Assignment changed.", "assignment_changed");
			const target = {
				serverUrl,
				identityId: current.identity_id,
				runtimeId,
				handle: current.handle,
				preference: current.preference === "auto" ? ("paused" as const) : current.preference,
				endpoint: receiver.endpoint,
				replay: false,
			};
			const transition = await enterTransition(
				journal,
				receiver.context_key,
				current,
				"preference",
				target,
				deadline,
			);
			entered.push({ contextKey: receiver.context_key, transition });
		}
		while (
			receivers.some((receiver) =>
				journal
					.statusInputs(performance.now() + TICK_IDLE_MS, { receiverId: receiver.id })
					.some(({ replyLocks }) =>
						replyLocks.some((lock) => processOutcome(lock.pid, lock.process_start) !== "dead"),
					),
			)
		) {
			if (performance.now() >= deadline - OUTPUT_RESERVE_MS)
				throw new CliError("A reply is still in progress for this runtime.", "reply_in_progress");
			await Bun.sleep(TICK_BUSY_MS);
		}
	} catch (error) {
		release();
		throw error;
	}
	return release;
}

function printAgentLogout(remoteRevocation: RemoteRevocation): void {
	console.log(`${green("✓")} Agent session cleared.`);
	if (remoteRevocation.status === "confirmed") console.log(dim("Remote revocation confirmed."));
	else if (remoteRevocation.status === "failed")
		console.log(dim(`Remote revocation failed: ${remoteRevocation.error?.message ?? "unknown error"}`));
	else console.log(dim("Remote revocation was unavailable because its saved credentials were incomplete."));
}
