import { defineCommand } from "@bunli/core";
import { bold, brand, cyan, dim, printTable } from "../lib/format.js";
import { getOrganizationProfilePath, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../lib/runtime.js";

const orgsCommand = defineCommand({
	name: "orgs",
	description: "List organizations or show an organization profile",
	handler: async ({ positional }) => {
		const runtime = await requireAuthenticatedRuntime();

		if (positional[0]) {
			const org = await resolveRuntimeOrg(runtime, positional[0]);
			if (!org.slug) throw new Error(`Organization "${org.name}" does not have a profile slug.`);
			const profile = await runtime.api.getOrganizationProfile(org.slug);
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
			console.log(`${brand("▸ yello")} ${dim("linked organization")}\n`);
			console.log(`  ${bold(org.name)}  ${dim(org.slug ?? "")}  ${dim(org.id)}`);
			const profilePath = getOrganizationProfilePath(org);
			if (profilePath) console.log(`  ${dim(`profile: ${profilePath}`)}`);
			return;
		}

		const orgs = await runtime.api.listOrganizations();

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
