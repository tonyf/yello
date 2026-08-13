import { defineCommand } from "@bunli/core";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { getAgentHandle, getAgentProfilePath, requireAuthenticatedRuntime } from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List your agents",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const agents = await runtime.api.listOwnerScopeAgents();

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.list",
						{ agents: agents.map((agent) => projectAgent(agent)) },
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (agents.length === 0) {
				console.log(dim("No agents yet. Run `yello agents create <name>` or `yello login --agent`."));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("agents")}\n`);
			for (const [kind, label] of [
				["persistent", "Persistent"],
				["ephemeral", "Ephemeral sessions"],
			] as const) {
				const group = agents.filter((agent) => agent.kind === kind);
				if (group.length === 0) continue;
				console.log(`  ${bold(label)}\n`);
				for (const agent of group) {
					const handle = getAgentHandle(agent);
					const username = agent.username ? cyan(handle ?? agent.username) : "";
					const pub = agent.isPublic ? dim(" · public") : "";
					const desc = agent.description ? dim(` - ${agent.description}`) : "";
					console.log(`  ${bold(agent.name)} ${username}${pub}${desc}`);
					console.log(`  ${dim(`id: ${agent.agentId}`)}`);
					const profilePath = getAgentProfilePath(agent.ownerHandle, agent.username);
					if (profilePath) console.log(`  ${dim(`profile: ${profilePath}`)}`);
					console.log();
				}
			}
		}),
});

export default listCommand;
