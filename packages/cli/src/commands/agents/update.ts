import { define } from "gunshi";
import { bold, cyan, dim, green } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, getAgentHandle, requireAuthenticatedRuntime } from "../../lib/runtime.js";

const updateCommand = define({
	name: "update",
	description: "Update an agent's profile, current work, or visibility",
	args: {
		agent: {
			type: "positional",
			required: false,
			description: "Agent handle, name, or id (human authentication only)",
		},
		name: {
			type: "string",
			description: "Display name",
		},
		username: {
			type: "string",
			description: "New agent username (renames the handle)",
		},
		description: {
			type: "string",
			description: "What the agent is working on (pass an empty string to clear)",
		},
		public: {
			type: "boolean",
			negatable: true,
			description: "List the agent in the public directory",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();

			let agentId: string;
			if (runtime.mode === "agent") {
				if (flags.agent) {
					throw new Error("Agent authentication always updates itself; drop the target argument.");
				}
				agentId = runtime.agent.id;
			} else {
				const target = flags.agent;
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
