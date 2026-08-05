import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../../lib/format.js";
import { jsonDocument, projectOrganizationScope, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { getOrganizationScopes, organizationTeamsCount } from "./helpers.js";

const listCommand = defineCommand({
	name: "list",
	description: "List organizations in your scopes",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organizations = getOrganizationScopes(scopes);

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.list",
						{ organizations: organizations.map((scope) => projectOrganizationScope(scope)) },
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("orgs")}\n`);
			if (organizations.length === 0) {
				console.log(dim("No organizations in your scopes."));
				return;
			}

			for (const org of organizations) {
				console.log(`${bold(org.name)} ${dim(`(${org.slug})`)}`);
				printTable([
					["Role", org.role],
					["Teams", String(organizationTeamsCount(org))],
				]);
			}
		}),
});

export default listCommand;
