import { define } from "gunshi";
import { bold, dim } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const listCommand = define({
	name: "list",
	description: "List the swarms this agent belongs to",
	examples: `$ yello --as <owner/agent> swarm list
$ yello --as <owner/agent> swarm list --all`,
	args: {
		all: { type: "boolean", description: "Include ended swarms", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const result = await runtime.api.swarms(flags.all ? "all" : "active");
			if (!flags.pretty) return printSuccess("swarm.list", result, runtimeMeta(runtime));
			if (result.swarms.length === 0) {
				console.log(dim("No swarms."));
				return;
			}
			for (const { swarm, membership } of result.swarms) {
				console.log(`${bold(swarm.name)} ${dim(`${swarm.status} · ${membership?.role ?? "owner"}`)}`);
			}
		}),
});

export default listCommand;
