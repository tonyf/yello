import { define } from "gunshi";
import { type AgentHandle, invocationHandle } from "@/lib/agent-identity";
import { type RemoteRevocation, revokeRemote } from "@/lib/agent-revocation";
import { FileAgentStorage } from "@/lib/agent-storage";
import { dim, green } from "@/lib/format";
import { createHumanAuthClient } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { prettyArg, printDocument, success } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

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

/** Revoke and forget one handle's credentials, pending or active. */
async function runAgentLogout(handle: AgentHandle, pretty: boolean): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const identity = storage.getIdentity(handle.handle, serverUrl);
	if (!identity) {
		const data = { identity: "agent" as const, handle: handle.handle, loggedOut: false, reason: "not_authenticated" };
		if (pretty) console.log(`No authorization is saved for ${handle.handle}.`);
		else printDocument(success("logout", data, { serverUrl }));
		return;
	}

	let remoteRevocation: RemoteRevocation;
	try {
		remoteRevocation = await revokeRemote(storage, identity.agentId);
	} finally {
		try {
			await storage.deleteAgentConnection(identity.agentId);
		} finally {
			storage.deleteIdentity(handle.handle, serverUrl);
		}
	}

	const data = { identity: "agent" as const, handle: handle.handle, loggedOut: true, remoteRevocation };
	if (pretty) {
		console.log(`${green("✓")} Credentials for ${handle.handle} cleared.`);
		if (remoteRevocation.status === "confirmed") console.log(dim("Remote revocation confirmed."));
		else if (remoteRevocation.status === "failed") {
			console.log(dim(`Remote revocation failed: ${remoteRevocation.error?.message ?? "unknown error"}`));
		} else {
			console.log(dim("Remote revocation was unavailable because its saved credentials were incomplete."));
		}
	} else {
		printDocument(success("logout", data, { serverUrl }));
	}
}

const logoutCommand = define({
	name: "logout",
	description: "Revoke and forget the human session, or an agent identity selected with --as",
	examples: `$ yello logout
$ yello --as tony/parser-x9q2 logout`,
	args: {
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const handle = invocationHandle();
		return handle ? runAgentLogout(handle, flags.pretty) : runHumanLogout(flags.pretty);
	},
});

export default logoutCommand;
