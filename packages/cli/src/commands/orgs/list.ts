import { define } from "gunshi";
import { bold, brand, dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectOrganizationScope, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { getOrganizationScopes, organizationTeamsCount } from "./helpers.js";

const listCommand = define({
	name: "list",
	description: "List organizations in your scopes",
	args: {
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organizations = getOrganizationScopes(scopes);

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.list",
						{
							organizations: organizations.map((scope) => projectOrganizationScope(scope)),
							activeOrganizationId: runtime.activeOrganizationId,
						},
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
				const active = org.id === runtime.activeOrganizationId ? ` ${green("active")}` : "";
				console.log(`${bold(org.name)} ${dim(`(${org.slug})`)}${active}`);
				printTable([
					["Role", org.role],
					["Teams", String(organizationTeamsCount(org))],
				]);
			}
		}),
});

export default listCommand;
