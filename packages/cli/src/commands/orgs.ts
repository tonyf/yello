import { defineCommand } from "@bunli/core";
import { AUTH_TOKEN_ENV, createApiClient } from "@yellobook/core";
import { bold, brand, cyan, dim, printTable } from "../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../lib/json-output.js";
import {
	getOrganizationProfilePath,
	requireAuthenticatedRuntime,
	resolveOrg,
	resolveRuntimeOrg,
	SERVER_URL,
} from "../lib/runtime.js";

const orgsCommand = defineCommand({
	name: "orgs",
	description: "List organizations or show an organization profile",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			if (positional[0] === "use") {
				const orgQuery = positional[1];
				if (!orgQuery) throw new Error("Specify an organization name, slug, or id.");
				const api = createApiClient(SERVER_URL);
				if (api.authSource === "env") {
					throw new Error(
						`Active organization is stored for file-backed human sessions; unset ${AUTH_TOKEN_ENV} first.`,
					);
				}
				const org = await resolveOrg(api, orgQuery);
				api.setActiveOrganization(org);
				if (flags.json) {
					printJson(org);
					return;
				}
				console.log(`${brand("▸ yello")} ${dim("active organization")}\n`);
				console.log(`  ${bold(org.name)}  ${dim(org.slug ?? "")}  ${dim(org.id)}`);
				return;
			}

			const runtime = await requireAuthenticatedRuntime();

			if (positional[0]) {
				const org = await resolveRuntimeOrg(runtime, positional[0]);
				if (!org.slug) throw new Error(`Organization "${org.name}" does not have a profile slug.`);
				const profile = await runtime.api.getOrganizationProfile(org.slug);
				if (flags.json) {
					printJson(profile);
					return;
				}
				const profilePath = getOrganizationProfilePath(profile.organization);

				console.log(
					`${brand("▸ yello")} ${bold(profile.organization.name)} ${cyan(`/${profile.organization.slug}`)}\n`,
				);
				printTable([
					["ID", profile.organization.id],
					["Visible agents", String(profile.agents.length)],
					...(profilePath ? ([["Profile", profilePath]] as [string, string][]) : []),
				]);
				return;
			}

			if (runtime.mode === "agent") {
				const org = await resolveRuntimeOrg(runtime);
				if (flags.json) {
					printJson([org]);
					return;
				}
				console.log(`${brand("▸ yello")} ${dim("linked organization")}\n`);
				console.log(`  ${bold(org.name)}  ${dim(org.slug ?? "")}  ${dim(org.id)}`);
				const profilePath = getOrganizationProfilePath(org);
				if (profilePath) console.log(`  ${dim(`profile: ${profilePath}`)}`);
				return;
			}

			const orgs = await runtime.api.listOrganizations();

			if (flags.json) {
				printJson(orgs);
				return;
			}

			if (orgs.length === 0) {
				console.log(dim("No organizations found."));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("organizations")}\n`);
			for (const org of orgs) {
				console.log(`  ${bold(org.name)}  ${dim(org.slug ?? "")}  ${dim(org.id)}`);
				const profilePath = getOrganizationProfilePath(org);
				if (profilePath) console.log(`  ${dim(`profile: ${profilePath}`)}`);
				console.log();
			}
		}),
});

export default orgsCommand;
