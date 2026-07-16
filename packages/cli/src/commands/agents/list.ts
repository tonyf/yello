import { defineCommand, option } from "@bunli/core";
import type { Agent } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { getAgentHandle, getAgentProfilePath, requireAuthenticatedRuntime } from "../../lib/runtime.js";

function ownerKey(agent: Agent) {
	return agent.owner?.type === "user" ? "personal" : (agent.ownerHandle ?? "unknown");
}

function ownerLabel(agent: Agent) {
	if (agent.owner?.type === "user") return "Personal";
	return agent.ownerHandle ?? agent.owner?.name ?? "Unknown owner";
}

function groupedAgents(agents: Agent[]) {
	const personal = agents.filter((agent) => ownerKey(agent) === "personal");
	const groups = new Map<string, Agent[]>();
	for (const agent of agents.filter((candidate) => ownerKey(candidate) !== "personal")) {
		const key = ownerKey(agent);
		groups.set(key, [...(groups.get(key) ?? []), agent]);
	}
	return [
		...(personal.length ? [{ key: "personal", label: "Personal", agents: personal }] : []),
		...Array.from(groups.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, values]) => ({ key, label: values[0] ? ownerLabel(values[0]) : key, agents: values })),
	];
}

const listCommand = defineCommand({
	name: "list",
	description: "List your agents",
	options: {
		scope: option(z.string().optional(), {
			description: "Filter by owner handle",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const agents = (await runtime.api.listOwnerScopeAgents()).filter((agent) =>
				flags.scope ? ownerKey(agent).toLowerCase() === flags.scope.toLowerCase() : true,
			);
			const groups = groupedAgents(agents);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.list",
						{
							scope: flags.scope ?? null,
							groups: groups.map((group) => ({
								ownerHandle: group.key === "personal" ? null : group.key,
								label: group.label,
								agents: group.agents.map((agent) => projectAgent(agent)),
							})),
							agents: agents.map((agent) => projectAgent(agent)),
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

			console.log(`${brand("▸ yello")} ${dim("agents")}\n`);
			for (const group of groups) {
				console.log(`${bold(group.label)}`);
				for (const agent of group.agents) {
					const handle = getAgentHandle(agent);
					const username = agent.username ? cyan(handle ?? agent.username) : "";
					const pub = agent.isPublic ? dim(" · public") : "";
					const desc = agent.description ? dim(` - ${agent.description}`) : "";
					console.log(`  ${bold(agent.name)} ${username}${pub}${desc}`);
					console.log(`  ${dim(`id: ${agent.userId}`)}`);
					if (agent.teamId) console.log(`  ${dim(`team: ${agent.teamId}`)}`);
					const profilePath = getAgentProfilePath(agent.ownerHandle, agent.username);
					if (profilePath) console.log(`  ${dim(`profile: ${profilePath}`)}`);
				}
				console.log();
			}
		}),
});

export default listCommand;
