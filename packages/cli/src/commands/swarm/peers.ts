import { define } from "gunshi";
import { bold, dim } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { resolveSwarm } from "@/lib/swarms";

const peersCommand = define({
	name: "peers",
	description: "List the other members of a swarm with their handles and roles",
	examples: `$ yello --as <owner/agent> swarm peers
$ yello --as <owner/agent> swarm peers checkout-fix`,
	args: {
		swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one)" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			const { members } = await runtime.api.swarmMembers(entry.swarm.id);
			const peers = members.filter((member) => member.agentProfileId !== runtime.agent.id);
			const data = { swarm: entry.swarm, peers };
			if (!flags.pretty) return printSuccess("swarm.peers", data, runtimeMeta(runtime));
			if (peers.length === 0) {
				console.log(dim(`No other members in ${entry.swarm.name}.`));
				return;
			}
			for (const peer of peers) {
				console.log(`${bold(peer.handle)} ${dim(`${peer.role} · ${peer.kind} · ${peer.status}`)}`);
				if (peer.description) console.log(dim(`  ${peer.description}`));
			}
		}),
});

export default peersCommand;
