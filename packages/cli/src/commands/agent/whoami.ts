import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { bold, brand, dim, printTable } from "../../lib/format.js";
import { requireSession, SERVER_URL } from "../../lib/runtime.js";

const whoamiCommand = defineCommand({
	name: "whoami",
	description: "Show the current agent-scoped identity",
	handler: async () => {
		const api = createApiClient(SERVER_URL);
		const session = await requireSession(api);
		if (session.user.role !== "agent") {
			throw new Error("Current authorization is not agent-scoped. Run `yello login` and choose an agent scope.");
		}

		console.log(`${brand("▸ yello")} ${dim("agent authorization")}\n`);
		printTable([
			["Name", bold(session.user.name)],
			["User ID", session.user.id],
			["Role", session.user.role],
		]);
	},
});

export default whoamiCommand;
