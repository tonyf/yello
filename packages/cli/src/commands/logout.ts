import { defineCommand } from "@bunli/core";
import { AUTH_TOKEN_ENV, createApiClient } from "@yellobook/core";
import { dim, green } from "../lib/format.js";
import { SERVER_URL } from "../lib/runtime.js";

const logoutCommand = defineCommand({
	name: "logout",
	description: "Sign out and clear session",
	handler: async () => {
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
