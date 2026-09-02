import { define } from "gunshi";
import { FileAgentStorage } from "@/lib/agent-storage";
import { bold, dim, green } from "@/lib/format";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { addSwarmMembers, normalizeRole, requireOrchestrator, resolveSwarm, splitList } from "@/lib/swarms";

const addCommand = define({
	name: "add",
	description: "Add workers to a swarm by role (new agents) or by handle (existing agents)",
	examples: `$ yello --as <owner/agent> swarm add checkout-fix --roles tester
$ yello --as <owner/agent> swarm add checkout-fix --agents tony/front-desk`,
	args: {
		swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one)" },
		roles: { type: "string", multiple: true, description: "Worker roles to create as new ephemeral agents" },
		agents: { type: "string", multiple: true, description: "Existing agent handles to enroll as workers" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const roles = splitList(flags.roles).map(normalizeRole);
		const agents = splitList(flags.agents);
		if (roles.length === 0 && agents.length === 0) {
			throw new CliError("Provide at least one --roles or --agents value.", "invalid_arguments");
		}
		return withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			requireOrchestrator(entry, runtime.agent.handle);
			const { members: existing } = await runtime.api.swarmMembers(entry.swarm.id);
			const added = await addSwarmMembers({
				runtime,
				swarm: entry.swarm,
				roles,
				agents,
				existing,
				authorization: {
					serverUrl: runtime.serverUrl,
					storage: new FileAgentStorage(),
					open: false,
					pretty: flags.pretty,
				},
			});
			const data = { swarm: entry.swarm, ...added };
			if (!flags.pretty) return printSuccess("swarm.add", data, runtimeMeta(runtime));
			console.log(`${green("✓")} ${bold(entry.swarm.name)} updated.`);
			for (const member of added.members) {
				console.log(`  ${member.role.padEnd(16)} ${member.handle}${member.created ? "" : dim(" (existing)")}`);
			}
			for (const failure of added.failed) {
				console.log(dim(`  ${failure.role ?? failure.handle}: ${failure.error.message}`));
			}
		});
	},
});

export default addCommand;
