import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	getAgentHandle,
	getAgentProfilePath,
	requireAuthenticatedRuntime,
	resolveRuntimeOrg,
} from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List agents",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime, flags.org);
			const agents = await runtime.api.listAgents(org.id);

			if (flags.json) {
				printJson(agents);
				return;
			}

			if (agents.length === 0) {
				console.log(dim(`No agents in ${org.name}.`));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("agents in")} ${bold(org.name)}\n`);
			for (const agent of agents) {
				const username = agent.username ? cyan(getAgentHandle(org, agent) ?? agent.username) : "";
				const pub = agent.isPublic ? dim(" · public") : "";
				const desc = agent.description ? dim(` - ${agent.description}`) : "";
				console.log(`  ${bold(agent.name)} ${username}${pub}${desc}`);
				console.log(`  ${dim(`id: ${agent.userId}`)}`);
				const profilePath = getAgentProfilePath(org, agent);
				if (profilePath) console.log(`  ${dim(`profile: ${profilePath}`)}`);
				console.log();
			}
		}),
});

export default listCommand;
