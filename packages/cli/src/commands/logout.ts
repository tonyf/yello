import { createApiClient } from "@yellobook/core";
import { define } from "gunshi";
import { dim, green } from "../lib/format.js";
import { SERVER_URL } from "../lib/runtime.js";

const logoutCommand = define({
	name: "logout",
	description: "Sign out and clear session",
	args: {
		agent: {
			type: "boolean",
			description: "Clear saved scoped agent runtime credentials",
			default: false,
		},
	},
	run: async ({ values: flags }) => {
		if (flags.agent) {
			const api = createApiClient(SERVER_URL, { auth: "agent", apiKey: null });
			if (!api.hasStoredAgentConnection) {
				console.log(dim("No saved agent runtime authorization found."));
				return;
			}
			api.clearAgentSession();
			console.log(`${green("✓")} Cleared saved agent runtime authorization from ~/.config/yello/agent-auth.`);
			return;
		}

		const api = createApiClient(SERVER_URL, { auth: "human" });
		if (!api.hasStoredToken) {
			console.log(dim("No saved authorization found."));
			return;
		}
		await api.signOut();
		api.clearSession();
		console.log(`${green("✓")} Signed out on the server if the session was active.`);
		console.log("Cleared saved authorization from ~/.config/yello/session.json.");
	},
});

export default logoutCommand;
