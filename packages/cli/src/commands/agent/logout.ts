import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { dim, green } from "../../lib/format.js";
import { SERVER_URL } from "../../lib/runtime.js";

const logoutCommand = defineCommand({
	name: "logout",
	description: "Clear local Agent Auth runtime credentials",
	handler: async () => {
		const api = createApiClient(SERVER_URL, { auth: "agent" });
		if (!api.hasStoredAgentConnection) {
			console.log(dim("No agent runtime credentials found."));
			return;
		}
		api.clearAgentSession();
		console.log(`${green("✓")} Agent runtime credentials cleared.`);
	},
});

export default logoutCommand;
