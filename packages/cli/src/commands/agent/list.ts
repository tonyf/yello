import { define } from "gunshi";
import { FileAgentStorage } from "@/lib/agent-storage";
import { bold, dim, printTable } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

const listCommand = define({
	name: "list",
	description: "List agent identities saved for the current server",
	args: { pretty: prettyArg },
	run: async ({ values }) => {
		const serverUrl = getServerUrl();
		const identities = new FileAgentStorage().listIdentities(serverUrl);

		if (!values.pretty) return printSuccess("agent.list", { identities }, { serverUrl });

		if (identities.length === 0) return console.log(dim("No saved agent identities."));
		printTable(identities.map((identity) => [bold(identity.handle), identity.kind ?? "agent"]));
	},
});

export default listCommand;
