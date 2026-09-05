import { define } from "gunshi";
import { type RemoteRevocation, revokeRemote } from "@/lib/agent-revocation";
import { FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";
import { dim, green } from "@/lib/format";
import { createHumanAuthClient } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { prettyArg, printDocument, success } from "@/lib/json-output";
import { getServerUrl, selectedAgentHandle } from "@/lib/runtime";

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

function agentLogoutTarget(storage: FileAgentStorage, serverUrl: string, sessionKey: string) {
	const selected = selectedAgentHandle();
	if (selected) {
		return {
			binding: storage.getIdentity(selected.handle, serverUrl),
			identity: { handle: selected.handle },
			missingMessage: `No authorization is saved for ${selected.handle}.`,
			clear: () => storage.deleteIdentity(selected.handle, serverUrl),
		};
	}
	return {
		binding: storage.getSession(sessionKey, serverUrl),
		identity: {},
		missingMessage: "No agent authorization is saved.",
		clear: () => storage.deleteSession(sessionKey, serverUrl),
	};
}

async function runAgentLogout(pretty: boolean): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { key } = resolveSessionKey();
	const target = agentLogoutTarget(storage, serverUrl, key);
	if (!target.binding) {
		const data = {
			identity: "agent" as const,
			...target.identity,
			loggedOut: false,
			reason: "not_authenticated",
		};
		if (pretty) console.log(target.missingMessage);
		else printDocument(success("logout", data, { serverUrl }));
		return;
	}

	let remoteRevocation: RemoteRevocation;
	try {
		remoteRevocation = await revokeRemote(storage, target.binding.agentId);
	} finally {
		try {
			await storage.deleteAgentConnection(target.binding.agentId);
		} finally {
			target.clear();
		}
	}

	const data = {
		identity: "agent" as const,
		...target.identity,
		loggedOut: true,
		remoteRevocation,
	};
	if (pretty) {
		console.log(`${green("✓")} Agent session cleared.`);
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
	description: "Revoke and forget a human or agent session",
	args: {
		agent: { type: "boolean", description: "Revoke and forget the current agent session", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		flags.agent || selectedAgentHandle() ? runAgentLogout(flags.pretty) : runHumanLogout(flags.pretty),
});

export default logoutCommand;
