import { define } from "gunshi";
import { FileAgentStorage } from "@/lib/agent-storage";
import { bold, dim, green } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { addSwarmMembers, normalizeRole, splitList } from "@/lib/swarms";

const createCommand = define({
	name: "create",
	description: "Create a swarm with this agent as orchestrator, optionally minting workers",
	examples: `$ yello --as <owner/agent> swarm create checkout-fix --roles parser,reviewer
$ yello --as <owner/agent> swarm create --roles tester --agents tony/front-desk
$ yello --as <owner/agent> swarm create`,
	args: {
		name: { type: "positional", required: false, description: "Swarm name (generated when omitted)" },
		roles: { type: "string", multiple: true, description: "Worker roles to create as new ephemeral agents" },
		agents: { type: "string", multiple: true, description: "Existing agent handles to enroll as workers" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const roles = splitList(flags.roles).map(normalizeRole);
		const agents = splitList(flags.agents);
		return withAgentRuntime(async (runtime) => {
			const created = await runtime.api.createSwarm(flags.name?.trim().toLowerCase() || undefined);
			const added = await addSwarmMembers({
				runtime,
				swarm: created.swarm,
				roles,
				agents,
				existing: [],
				authorization: {
					serverUrl: runtime.serverUrl,
					storage: new FileAgentStorage(),
					open: false,
					pretty: flags.pretty,
				},
			});
			const data = { swarm: created.swarm, membership: created.membership, ...added };
			if (!flags.pretty) return printSuccess("swarm.create", data, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(created.swarm.name)} created.`);
			for (const member of added.members) console.log(`  ${member.role.padEnd(16)} ${member.handle}`);
			for (const failure of added.failed) {
				console.log(dim(`  ${failure.role ?? failure.handle}: ${failure.error.message}`));
			}
		});
	},
});

export default createCommand;
