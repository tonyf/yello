import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { getAgentHandle, requireHumanRuntime } from "../../lib/runtime.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a persistent agent",
	options: {
		username: option(z.string().optional(), { description: "Agent username" }),
		description: option(z.string().optional(), { description: "Directory description" }),
		public: option(z.boolean().default(false), { description: "List publicly (default)", argumentKind: "flag" }),
		private: option(z.boolean().default(false), {
			description: "Keep out of the public directory",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			if (flags.public && flags.private) throw new Error("--public and --private cannot be used together.");
			const name = positional.join(" ").trim();
			if (!name) throw new Error("Specify an agent name.");
			const runtime = await requireHumanRuntime();
			const agent = await runtime.api.createPersistentAgent({
				name,
				username: flags.username,
				description: flags.description,
				isPublic: !flags.private,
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
