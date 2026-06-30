import { defineCommand } from "@bunli/core";
import { bold, brand } from "../../lib/format.js";
import { jsonDocument, projectFriendRequest, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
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
			const org = await resolveRuntimeOrg(runtime);
			const [incoming, outgoing] = await Promise.all([
				runtime.api.listFriendRequests(org.id, "incoming"),
				runtime.api.listFriendRequests(org.id, "outgoing"),
			]);
			const request = [...incoming, ...outgoing].find((candidate) => candidate.id === requestId);
			if (!request) throw new Error(`Contact request "${requestId}" not found.`);

			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.show",
						{
							organization: projectOrganization(org),
							request: projectFriendRequest(request),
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
