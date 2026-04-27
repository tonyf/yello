import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { requireSession, SERVER_URL } from "../lib/runtime.js";

const whoamiCommand = defineCommand({
	name: "whoami",
	description: "Show current session info",
	handler: async () => {
		const api = createApiClient(SERVER_URL);
		const session = await requireSession(api);

		console.log(`${brand("▸ yello")} ${dim("session")}\n`);
		printTable([
			["Name", bold(session.user.name)],
			["Email", session.user.email],
			["User ID", session.user.id],
			["Role", session.user.role],
		]);
	},
});

export default whoamiCommand;
