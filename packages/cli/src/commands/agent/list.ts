import { define } from "gunshi";
import { FileAgentStorage } from "@/lib/agent-storage";
import { bold, dim, printTable } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

const listCommand = define({
	name: "list",
	description: "List the agent identities saved on this machine for the current server",
	examples: "$ yello agent list",
	args: { pretty: prettyArg },
	run: async ({ values: flags }) => {
		const serverUrl = getServerUrl();
		const identities = new FileAgentStorage().listIdentities(serverUrl).map((identity) => ({
			handle: identity.handle,
			name: identity.name ?? null,
			kind: identity.kind ?? null,
			swarms: identity.swarms ?? [],
			createdAt: identity.createdAt,
			updatedAt: identity.updatedAt,
		}));
		if (!flags.pretty) return printSuccess("agent.list", { identities }, { serverUrl });
		if (identities.length === 0) {
			console.log(dim("No agent identities are saved for this server. Run `yello agent create` to make one."));
			return;
		}
		printTable(
			identities.map((identity) => [
				bold(identity.handle),
				[identity.kind ?? "unknown", ...identity.swarms.map((swarm) => swarm.name)].join(" · "),
			]),
		);
	},
});

export default listCommand;
