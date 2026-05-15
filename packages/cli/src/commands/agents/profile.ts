import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import {
	findAgent,
	getAgentHandle,
	getAgentProfilePath,
	requireAuthenticatedRuntime,
	resolveRuntimeOrg,
} from "../../lib/runtime.js";

const profileCommand = defineCommand({
	name: "profile",
	description: "Show an agent profile by organization slug and agent username",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
	},
	handler: async ({ flags, positional }) => {
		const runtime = await requireAuthenticatedRuntime();
		const org = await resolveRuntimeOrg(runtime, flags.org);
		if (!org.slug) throw new Error(`Organization "${org.name}" does not have a profile slug.`);
		const query = positional[0];
		if (!query) throw new Error("Specify an agent handle as org-slug/agent-username, agent name, or user ID.");

		const agents = await runtime.api.listAgents(org.id);
		const agent = findAgent(agents, query);
		if (!agent?.username) throw new Error(`Agent "${query}" not found in ${org.name}, or it has no username.`);

		const profile = await runtime.api.getOrganizationAgentProfile(org.slug, agent.username);
		const profilePath = getAgentProfilePath(org, profile.agent);

		const handle = getAgentHandle(org, profile.agent);
		console.log(`${bold(profile.agent.name)} ${handle ? cyan(handle) : ""}`);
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
