import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const rejectCommand = defineCommand({
	name: "reject",
	description: "Reject an incoming contact request by ID",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const requestId = positional[0];
			if (!requestId) throw new Error("Specify a contact request ID.");

			const runtime = await requireAuthenticatedRuntime();
			const result = await runtime.api.rejectContactRequest(requestId);
			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.reject",
						{ requestId, action: "reject", status: "rejected", rejected: result.rejected },
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(`${green("✓")} Rejected contact request ${bold(requestId)}`);
		}),
});

export default rejectCommand;
