import { defineCommand, option } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { z } from "zod";
import { bold, green } from "../../lib/format.js";
import { findAgent, requireSession, resolveOrg, SERVER_URL } from "../../lib/runtime.js";

const apiKeyCommand = defineCommand({
	name: "api-key",
	description: "Generate an API key for an agent",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
	},
	handler: async ({ flags, positional }) => {
		const api = createApiClient(SERVER_URL);
		await requireSession(api);
		const org = await resolveOrg(api, flags.org);
		const query = positional[0];
		if (!query) throw new Error("Specify an agent name, @username, or user ID.");

		const agents = await api.listAgents(org.id);
		const agent = findAgent(agents, query);
		if (!agent) throw new Error(`Agent "${query}" not found in ${org.name}.`);

		const key = await api.createApiKeyForAgent(agent.memberId);
		const label = agent.username ? `${agent.name} (@${agent.username})` : agent.name;

		console.log(`${green("✓")} API key for ${bold(label)}\n`);
		console.log(`  ${key}`);
	},
});

export default apiKeyCommand;
