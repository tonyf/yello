import { define } from "gunshi";
import { type RemoteRevocation, revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage } from "@/lib/agent-storage";
import { cancelProvisioning } from "@/lib/assigned-agent";
import { dim, green } from "@/lib/format";
import { createHumanAuthClient } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { resolveAgentTarget, resolveCommandIdentity } from "@/lib/identity";
import { prettyArg, printDocument, success } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";
import { assignedAuthTarget } from "@/lib/session-auth";
import { readSessionAssignment } from "@/lib/session-store";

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

async function runHumanLogout(pretty: boolean): Promise<void> {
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

async function runAgentLogout(pretty: boolean): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const source = resolveAgentTarget();
	const assignment = source.kind === "agent-session" ? readSessionAssignment(source.key, serverUrl) : null;
	if (assignment && !(await storage.getAgentConnection(assignment.runtimeId))) {
		// Keep the assignment as a fence against stale credentials for another identity.
		if (pretty) console.log("No agent authorization is saved.");
		else
			printDocument(
				success("logout", { identity: "agent", loggedOut: false, reason: "not_authenticated" }, { serverUrl }),
			);
		return;
	}
	const target = assignedAuthTarget(source, serverUrl, storage);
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

function printAgentLogout(remoteRevocation: RemoteRevocation): void {
	console.log(`${green("✓")} Agent session cleared.`);
	if (remoteRevocation.status === "confirmed") console.log(dim("Remote revocation confirmed."));
	else if (remoteRevocation.status === "failed")
		console.log(dim(`Remote revocation failed: ${remoteRevocation.error?.message ?? "unknown error"}`));
	else console.log(dim("Remote revocation was unavailable because its saved credentials were incomplete."));
}

const logoutCommand = define({
	name: "logout",
	description: "Revoke and forget a human or agent session",
	args: {
		agent: { type: "boolean", description: "Revoke and forget the current agent session", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		resolveCommandIdentity(flags.agent) === "agent" ? runAgentLogout(flags.pretty) : runHumanLogout(flags.pretty),
});

export default logoutCommand;
