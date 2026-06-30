import { defineCommand } from "@bunli/core";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectAgent, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	getAgentHandle,
	getAgentProfilePath,
	requireAuthenticatedRuntime,
	resolveRuntimeOrg,
} from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List your agents",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime);
			const agents = await runtime.api.listAgents(org.id);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.list",
						{
							organization: projectOrganization(org),
							agents: agents.map((agent) => projectAgent(agent, org)),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (agents.length === 0) {
				console.log(dim("No agents yet."));
				return;
			}

			const header = runtime.mode === "agent" ? `agents owned by ${bold(org.name)}` : `your agents`;
			console.log(`${brand("▸ yello")} ${dim(header)}\n`);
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
