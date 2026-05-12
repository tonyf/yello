import { defineCommand, option } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { findAgent, openAgentShell, requireSession, resolveOrg, SERVER_URL } from "../../lib/runtime.js";

const becomeCommand = defineCommand({
	name: "become",
	description: "Open a legacy admin API-key shell as an agent",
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

		console.log();
		console.log(`${brand("▸ yello")} ${dim("agent shell")}`);
		console.log(dim("--------------------------------------"));
		console.log(`  Agent  ${bold(label)}`);
		console.log(`  Org    ${org.name}`);
		console.log(`  Key    ${key.slice(0, 12)}...`);
		console.log(dim("--------------------------------------"));
		console.log(dim("  Legacy admin path: Agent Auth runtimes should use `yello agent login`."));
		console.log(dim('  YELLO_API_KEY is set. Type "exit" to return.'));
		console.log();

		await openAgentShell({ key, agent, org, serverUrl: SERVER_URL });
	},
});

export default becomeCommand;
