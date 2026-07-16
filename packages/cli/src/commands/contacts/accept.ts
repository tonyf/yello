import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const acceptCommand = defineCommand({
	name: "accept",
	description: "Accept an incoming contact request by ID",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const requestId = positional[0];
			if (!requestId) throw new Error("Specify a contact request ID.");

			const runtime = await requireAuthenticatedRuntime();
			const result = await runtime.api.acceptContactRequest(requestId);
			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.accept",
						{ requestId, action: "accept", status: "accepted", accepted: result.accepted },
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(`${green("✓")} Accepted contact request ${bold(requestId)}`);
		}),
});

export default acceptCommand;
