import { define } from "gunshi";
import { type RemoteRevocation, revokeRemote } from "../lib/agent-revocation.js";
import { FileAgentStorage, resolveSessionKey } from "../lib/agent-storage.js";
import { dim, green } from "../lib/format.js";
import { prettyArg, printDocument, success } from "../lib/json-output.js";
import { getServerUrl } from "../lib/runtime.js";

const logoutCommand = define({
	name: "logout",
	description: "Revoke and forget this agent session",
	args: { pretty: prettyArg },
	run: async ({ values: flags }) => {
		const serverUrl = getServerUrl();
		const storage = new FileAgentStorage();
		const { key } = resolveSessionKey();
		const binding = storage.getSession(key, serverUrl);
		if (!binding) {
			const data = { loggedOut: false, reason: "not_authenticated" };
			if (flags.pretty) console.log("No authorization is saved for this agent session.");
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
				storage.deleteSession(key, serverUrl);
			}
		}

		const data = { loggedOut: true, remoteRevocation };
		if (flags.pretty) {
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
	},
});

export default logoutCommand;
