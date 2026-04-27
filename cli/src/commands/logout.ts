import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { dim, green } from "../lib/format.js";
import { SERVER_URL } from "../lib/runtime.js";

const logoutCommand = defineCommand({
	name: "logout",
	description: "Sign out and clear session",
	handler: async () => {
		const api = createApiClient(SERVER_URL);
		if (!api.hasStoredToken) {
			console.log(dim("Not logged in."));
			return;
		}
		await api.signOut();
		console.log(`${green("✓")} Signed out.`);
	},
});

export default logoutCommand;
