import { define } from "gunshi";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, projectOrganizationScope, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { resolveOrganizationScope } from "./helpers.js";

const useCommand = define({
	name: "use",
	description: "Set this session's active organization",
	args: {
		organization: {
			type: "positional",
			required: false,
			description: "Organization slug",
		},
		personal: {
			type: "boolean",
			description: "Switch back to the personal scope",
		},
		json: jsonArg,
	},
	examples: `# Make acme the session's active organization
$ yello orgs use acme

# Switch back to the personal scope
$ yello orgs use --personal`,
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const slug = flags.organization;
			if (flags.personal && slug) throw new Error("Pass an organization slug or --personal, not both.");

			if (flags.personal) {
				const runtime = await requireHumanRuntime();
				await runtime.api.setActiveOrganization(null);
				if (flags.json) {
					printJson(jsonDocument("orgs.use", { active: { type: "personal" } }, runtimeMeta(runtime)));
					return;
				}
				console.log(`${green("✓")} Active scope is now ${bold("personal")}`);
				return;
			}

			if (!slug) throw new Error("Specify an organization slug or --personal.");
			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organization = resolveOrganizationScope(scopes, slug);
			await runtime.api.setActiveOrganization(organization.id);

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.use",
						{ active: { type: "organization", ...projectOrganizationScope(organization) } },
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(`${green("✓")} Active organization is now ${bold(organization.slug)}`);
		}),
});

export default useCommand;
