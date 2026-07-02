import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

const ORG_PLAN_NOTE = "Activate the Org plan in the web dashboard before invites, teams, or org agents will work.";

const createCommand = defineCommand({
	name: "create",
	description: "Create a real organization",
	options: {
		slug: option(z.string(), {
			description: "Organization slug",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const name = positional.join(" ").trim();
			if (!name) throw new Error("Specify an organization name.");

			const runtime = await requireHumanRuntime();
			const organization = await runtime.api.createOrganization({ name, slug: flags.slug });
			const slug = organization.slug ?? flags.slug;
			const profilePath = `/u/${slug}`;
			const settingsPath = `/dashboard/organizations/${slug}`;

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.create",
						{
							organization: {
								id: organization.id,
								name: organization.name,
								slug,
								logoUrl: organization.logo ?? null,
								profilePath,
								settingsPath,
							},
							next: {
								profilePath,
								settingsPath,
								orgPlan: ORG_PLAN_NOTE,
							},
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Created organization ${bold(organization.name)}`);
			printTable([
				["ID", organization.id],
				["Slug", slug],
				["Profile", profilePath],
				["Settings", settingsPath],
			]);
			console.log(dim(ORG_PLAN_NOTE));
		}),
});

export default createCommand;
