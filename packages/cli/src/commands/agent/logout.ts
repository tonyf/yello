import { defineCommand } from "@bunli/core";
import { AUTH_TOKEN_ENV, createApiClient } from "@yellobook/core";
import { dim, green } from "../../lib/format.js";
import { SERVER_URL } from "../../lib/runtime.js";

const logoutCommand = defineCommand({
	name: "logout",
	description: "Clear agent-scoped CLI authorization",
	handler: async () => {
		const api = createApiClient(SERVER_URL);
		if (!api.hasStoredToken) {
			console.log(dim(`No ${AUTH_TOKEN_ENV} authorization is set in this shell.`));
			return;
		}
		await api.signOut();
		console.log(`${green("✓")} Signed out on the server if the session was active.`);
		console.log(`Run this in your shell to clear local authorization: unset ${AUTH_TOKEN_ENV}`);
	},
});

export default logoutCommand;
