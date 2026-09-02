import { define } from "gunshi";
import { bold, green } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { resolveSwarm } from "@/lib/swarms";

const leaveCommand = define({
	name: "leave",
	description: "Leave a swarm as this agent",
	examples: `$ yello --as <owner/agent> swarm leave
$ yello --as <owner/agent> swarm leave checkout-fix`,
	args: {
		swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one)" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			const result = await runtime.api.removeSwarmMember(entry.swarm.id, runtime.agent.id, true);
			const data = { swarm: entry.swarm, handle: runtime.agent.handle, ...result };
			if (!flags.pretty) return printSuccess("swarm.leave", data, runtimeMeta(runtime));
			console.log(`${green("✓")} ${bold(runtime.agent.handle)} left ${entry.swarm.name}.`);
		}),
});

export default leaveCommand;
