import { defineCommand, option } from "@bunli/core";
import { AUTH_TOKEN_ENV, createApiClient } from "@yellobook/core";
import { z } from "zod";
import { dim, green } from "../lib/format.js";
import { SERVER_URL } from "../lib/runtime.js";

const logoutCommand = defineCommand({
	name: "logout",
	description: "Sign out and clear session",
	options: {
		agent: option(z.boolean().default(false), {
			description: "Clear saved scoped agent runtime credentials",
			argumentKind: "flag",
		}),
	},
	handler: async ({ flags }) => {
		if (flags.agent) {
			const api = createApiClient(SERVER_URL, { auth: "agent" });
			if (api.authSource === "env") {
				console.log(dim(`${AUTH_TOKEN_ENV} is set in this shell; unset it to clear agent API-key authorization.`));
				return;
			}
			if (!api.hasStoredAgentConnection) {
				console.log(dim("No saved agent runtime authorization found."));
				return;
			}
			api.clearAgentSession();
			console.log(`${green("✓")} Cleared saved agent runtime authorization from ~/.config/yello/agent-auth.`);
			return;
		}

		const api = createApiClient(SERVER_URL);
		if (!api.hasStoredToken) {
			console.log(dim("No saved authorization found."));
			return;
		}
		if (api.authSource === "env") {
			console.log(dim(`${AUTH_TOKEN_ENV} is set in this shell; unset it to clear agent authorization.`));
			return;
		}
		await api.signOut();
		api.clearSession();
		console.log(`${green("✓")} Signed out on the server if the session was active.`);
		console.log("Cleared saved authorization from ~/.config/yello/session.json.");
	},
});

export default logoutCommand;
