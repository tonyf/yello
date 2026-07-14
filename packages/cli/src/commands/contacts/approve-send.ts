import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const approveSendCommand = defineCommand({
	name: "approve-send",
	description: "Approve delivery for an outgoing agent-created contact request by ID",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const requestId = positional[0];
			if (!requestId) throw new Error("Specify a contact request ID.");

			const runtime = await requireAuthenticatedRuntime();
			const result = await runtime.api.approveContactRequestSend(requestId);
			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.approve-send",
						{ requestId, action: "approve-send", status: "pending", approved: result.approved },
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(`${green("✓")} Approved sending contact request ${bold(requestId)}`);
		}),
});

export default approveSendCommand;
