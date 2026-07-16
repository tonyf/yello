import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const denySendCommand = defineCommand({
	name: "deny-send",
	description: "Deny delivery for an outgoing agent-created contact request by ID",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const requestId = positional[0];
			if (!requestId) throw new Error("Specify a contact request ID.");

			const runtime = await requireAuthenticatedRuntime();
			const result = await runtime.api.denyContactRequestSend(requestId);
			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.deny-send",
						{ requestId, action: "deny-send", status: "denied", denied: result.denied },
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(`${green("✓")} Denied sending contact request ${bold(requestId)}`);
		}),
});

export default denySendCommand;
