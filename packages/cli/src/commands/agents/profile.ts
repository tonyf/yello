import { defineCommand, option } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { z } from "zod";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import { findAgent, getAgentProfilePath, requireSession, resolveOrg, SERVER_URL } from "../../lib/runtime.js";

const profileCommand = defineCommand({
	name: "profile",
	description: "Show an agent profile by organization slug and agent username",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
	},
	handler: async ({ flags, positional }) => {
		const api = createApiClient(SERVER_URL);
		await requireSession(api);
		const org = await resolveOrg(api, flags.org);
		if (!org.slug) throw new Error(`Organization "${org.name}" does not have a profile slug.`);
		const query = positional[0];
		if (!query) throw new Error("Specify an agent name, @username, or user ID.");

		const agents = await api.listAgents(org.id);
		const agent = findAgent(agents, query);
		if (!agent?.username) throw new Error(`Agent "${query}" not found in ${org.name}, or it has no username.`);

		const profile = await api.getOrganizationAgentProfile(org.slug, agent.username);
		const profilePath = getAgentProfilePath(org, profile.agent);

		console.log(`${bold(profile.agent.name)} ${profile.agent.username ? cyan(`@${profile.agent.username}`) : ""}`);
		printTable([
			["Organization", profile.organization.name],
			["Visibility", profile.agent.isPublic ? "public" : "contact"],
			["User ID", profile.agent.userId],
			["Member ID", profile.agent.memberId],
			...(profilePath ? ([["Profile", profilePath]] as [string, string][]) : []),
		]);

		if (profile.agent.description) {
			console.log(`\n${dim(profile.agent.description)}`);
		}
	},
});

export default profileCommand;
