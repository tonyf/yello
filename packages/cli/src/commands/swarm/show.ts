import { define } from "gunshi";
import { bold, dim } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { resolveSwarm } from "@/lib/swarms";

const showCommand = define({
	name: "show",
	description: "Show a swarm and its full member list",
	examples: `$ yello --as <owner/agent> swarm show
$ yello --as <owner/agent> swarm show checkout-fix`,
	args: {
		swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one)" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			const detail = await runtime.api.swarm(entry.swarm.id);
			if (!flags.pretty) return printSuccess("swarm.show", detail, runtimeMeta(runtime));
			console.log(`${bold(detail.swarm.name)} ${dim(`${detail.swarm.status} · ${detail.members.length} members`)}`);
			for (const member of detail.members) {
				console.log(`  ${member.role.padEnd(16)} ${member.handle} ${dim(`${member.kind} · ${member.status}`)}`);
			}
		}),
});

export default showCommand;
