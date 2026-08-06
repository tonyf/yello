import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, cyan, dim, green } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, getAgentHandle, requireAuthenticatedRuntime } from "../../lib/runtime.js";

const updateCommand = defineCommand({
	name: "update",
	description: "Update an agent's profile (agents update themselves; owners pass a handle or id)",
	options: {
		name: option(z.string().optional(), { description: "Display name" }),
		username: option(z.string().optional(), { description: "New agent username (renames the handle)" }),
		description: option(z.string().optional(), {
			description: "Directory description (pass an empty string to clear)",
		}),
		public: option(z.boolean().optional(), {
			description: "Whether the agent is listed in the public directory",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();

			let agentId: string;
			if (runtime.mode === "agent") {
				if (positional[0]) {
					throw new Error("Agent authentication always updates itself; drop the target argument.");
				}
				agentId = runtime.agent.id;
			} else {
				const target = positional[0];
				if (!target) throw new Error("Specify the agent to update as <owner>/<agent-username> or an agent id.");
				const agents = await runtime.api.listOwnerScopeAgents();
				const agent = findAgent(agents, target);
				if (!agent) throw new Error(`Agent "${target}" was not found among agents you own.`);
				agentId = agent.agentId;
			}

			const patch: Parameters<typeof runtime.api.updateAgent>[1] = {};
			if (flags.name !== undefined) patch.name = flags.name;
			if (flags.username !== undefined) patch.username = flags.username;
			if (flags.description !== undefined) patch.description = flags.description || null;
			if (flags.public !== undefined) patch.isPublic = flags.public;
			if (Object.keys(patch).length === 0) {
				throw new Error("Provide at least one of --name, --username, --description, or --public.");
			}

			const updated = await runtime.api.updateAgent(agentId, patch);

			if (flags.json) {
				printJson(jsonDocument("agents.update", { agent: projectAgent(updated) }, runtimeMeta(runtime)));
				return;
			}

			const handle = getAgentHandle(updated);
			console.log(`${green("✓")} Updated ${bold(updated.name)} ${handle ? cyan(handle) : ""}`);
			if (updated.description) console.log(`  ${dim(updated.description)}`);
			console.log(`  ${dim(`visibility: ${updated.isPublic ? "public" : "contact"}`)}`);
		}),
});

export default updateCommand;
