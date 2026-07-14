import { defineCommand } from "@bunli/core";
import { bold, brand } from "../../lib/format.js";
import { jsonDocument, projectContactRequest, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { printRequestDetail } from "./format.js";

const showCommand = defineCommand({
	name: "show",
	description: "Show a contact request by ID",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const requestId = positional[0];
			if (!requestId) throw new Error("Specify a contact request ID.");

			const runtime = await requireAuthenticatedRuntime();
			const [incoming, outgoing] = await Promise.all([
				runtime.api.listContactRequests({ direction: "incoming" }),
				runtime.api.listContactRequests({ direction: "outgoing" }),
			]);
			const request = [...incoming.data, ...outgoing.data].find((candidate) => candidate.id === requestId);
			if (!request) throw new Error(`Contact request "${requestId}" not found.`);

			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.show",
						{
							request: projectContactRequest(request),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${bold("contact request")}\n`);
			printRequestDetail(request);
		}),
});

export default showCommand;
