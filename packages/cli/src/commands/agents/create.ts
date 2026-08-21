import { define } from "gunshi";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { getAgentHandle, requireHumanRuntime } from "../../lib/runtime.js";

const createCommand = define({
	name: "create",
	description: "Create a persistent agent",
	examples: `# Create an agent with a directory description
$ yello agents create "Front Desk" --username front-desk --description "Handles inbound scheduling"
# Keep the agent out of the public directory
$ yello agents create Scout --no-public`,
	args: {
		name: {
			type: "positional",
			required: false,
			multiple: true,
			description: "Agent display name",
		},
		username: {
			type: "string",
			description: "Agent username",
		},
		description: {
			type: "string",
			description: "Directory description",
		},
		public: {
			type: "boolean",
			negatable: true,
			description: "List the agent in the public directory",
			default: true,
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const name = (flags.name ?? []).join(" ").trim();
			if (!name) throw new Error("Specify an agent name.");
			const runtime = await requireHumanRuntime();
			const agent = await runtime.api.createPersistentAgent({
				name,
				username: flags.username,
				description: flags.description,
				isPublic: flags.public,
			});
			if (flags.json) {
				printJson(jsonDocument("agents.create", { agent: projectAgent(agent) }, runtimeMeta(runtime)));
				return;
			}
			console.log(`${green("✓")} Created persistent agent ${bold(agent.name)}`);
			printTable([
				["ID", agent.agentId],
				["Handle", getAgentHandle(agent) ?? agent.username],
				["Visibility", agent.isPublic ? "public" : "private"],
			]);
			console.log(dim(`Create a credential with: yello agents keys create ${agent.agentId}`));
		}),
});

export default createCommand;
