import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { requireAuthenticatedRuntime } from "../lib/runtime.js";

const whoamiCommand = defineCommand({
	name: "whoami",
	description: "Show current session info",
	handler: async () => {
		const runtime = await requireAuthenticatedRuntime();

		console.log(`${brand("▸ yello")} ${dim("session")}\n`);
		printTable([
			["Name", bold(runtime.user.name)],
			["Email", runtime.user.email],
			["User ID", runtime.user.id],
			["Role", runtime.user.role],
			["Mode", runtime.mode],
		]);
	},
});

export default whoamiCommand;
