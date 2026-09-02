import { define } from "gunshi";
import {
	type AuthorizationOptions,
	authorizeAgent,
	discardExpiredCreations,
	printAuthorized,
	resolveCapabilities,
} from "@/lib/agent-authorization";
import { FileAgentStorage } from "@/lib/agent-storage";
import { prettyArg } from "@/lib/json-output";
import { defaultRuntimeName, getServerUrl } from "@/lib/runtime";

/**
 * Create a new ephemeral agent. The server generates the username from the
 * display name, so every call produces a new handle; the result tells the
 * caller which `--as` value to use from then on.
 */
const createCommand = define({
	name: "create",
	description: "Create a new ephemeral agent and print the handle to act as",
	examples: `$ yello agent create --name "Orchestrator"
$ yello agent create --name "Researcher" --reason "Drafting the Q3 plan"
$ yello agent create --name "Publisher" --capability profile:publish --open`,
	args: {
		name: { type: "string", description: "Display name; the username is generated from it" },
		capability: {
			type: "string",
			multiple: true,
			description: "Additional capability (repeat to replace optional workflow defaults)",
		},
		reason: { type: "string", description: "Why this runtime needs access" },
		open: { type: "boolean", description: "Open the approval page in the default browser", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const serverUrl = getServerUrl();
		const options: AuthorizationOptions = {
			command: "agent.create",
			serverUrl,
			storage: new FileAgentStorage(),
			capabilities: resolveCapabilities(flags.capability),
			reason: flags.reason,
			open: flags.open,
			pretty: flags.pretty,
		};
		await discardExpiredCreations(options);
		const name = flags.name?.trim() || defaultRuntimeName();
		printAuthorized(options, await authorizeAgent(options, { mode: "create", name }));
	},
});

export default createCommand;
