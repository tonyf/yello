import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../lib/runtime.js";

const whoamiCommand = defineCommand({
	name: "whoami",
	description: "Show current session info",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();

			if (flags.json) {
				printJson({ user: runtime.user, mode: runtime.mode });
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("session")}\n`);
			printTable([
				["Name", bold(runtime.user.name)],
				["Email", runtime.user.email],
				["User ID", runtime.user.id],
				["Role", runtime.user.role],
				["Mode", runtime.mode],
			]);
		}),
});

export default whoamiCommand;
