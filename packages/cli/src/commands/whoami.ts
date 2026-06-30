import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { jsonDocument, projectOrganization, runtimeMeta } from "../lib/json-contract.js";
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
				const organization =
					runtime.agentOrganization ??
					runtime.api.humanSession?.activeOrganization ??
					null;
				printJson(
					jsonDocument(
						"whoami",
						{
							user: runtime.user,
							mode: runtime.mode,
							organization: organization ? projectOrganization(organization) : null,
						},
						runtimeMeta(runtime),
					),
				);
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
