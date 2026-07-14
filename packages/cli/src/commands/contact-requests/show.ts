import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContactRequest, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findContactRequestById, requestActingAgent, resolveRequestScope } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { printRequestDetail } from "./format.js";

const showCommand = defineCommand({
	name: "show",
	description: "Show a contact request by ID",
	options: {
		as: option(z.string().optional(), { description: "Scope lookup to one managed agent" }),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const requestId = positional[0];
			if (!requestId) throw new Error("Specify a contact request ID.");
			const runtime = await requireAuthenticatedRuntime();
			const scope = await resolveRequestScope(runtime, flags.as);
			const request = await findContactRequestById(runtime, scope, requestId);
			const actingAgent = requestActingAgent(runtime, scope, request);
			if (flags.json) {
				printJson(
					jsonDocument(
						"contactRequests.show",
						{ actingAgent: projectActingAgent(actingAgent), request: projectContactRequest(request) },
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
