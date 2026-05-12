import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { bold, brand, cyan, dim, printTable } from "../lib/format.js";
import { getOrganizationProfilePath, requireSession, resolveOrg, SERVER_URL } from "../lib/runtime.js";

const orgsCommand = defineCommand({
	name: "orgs",
	description: "List organizations or show an organization profile",
	handler: async ({ positional }) => {
		const api = createApiClient(SERVER_URL);
		await requireSession(api);

		if (positional[0]) {
			const org = await resolveOrg(api, positional[0]);
			if (!org.slug) throw new Error(`Organization "${org.name}" does not have a profile slug.`);
			const profile = await api.getOrganizationProfile(org.slug);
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

		const orgs = await api.listOrganizations();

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
	},
});

export default orgsCommand;
