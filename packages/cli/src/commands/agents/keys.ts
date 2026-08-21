import { define } from "gunshi";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, requireHumanRuntime } from "../../lib/runtime.js";
import { defineGroup } from "../group.js";

async function resolvePersistentAgent(query: string) {
	const runtime = await requireHumanRuntime();
	const agent = findAgent(await runtime.api.listOwnerScopeAgents(), query);
	if (!agent || agent.kind !== "persistent") throw new Error(`Persistent agent "${query}" was not found.`);
	return { runtime, agent };
}

const listCommand = define({
	name: "list",
	description: "List a persistent agent's API keys",
	args: {
		agent: {
			type: "positional",
			required: false,
			description: "Agent handle, name, or id",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const query = flags.agent;
			if (!query) throw new Error("Specify an agent handle, name, or id.");
			const { runtime, agent } = await resolvePersistentAgent(query);
			const keys = await runtime.api.listAgentApiKeys(agent.agentId);
			if (flags.json) {
				printJson(jsonDocument("agents.keys.list", { agentId: agent.agentId, keys }, runtimeMeta(runtime)));
				return;
			}
			if (keys.length === 0) return console.log(dim("No API keys."));
			printTable(keys.map((key) => [key.id, `${key.name ?? "Unnamed"} (${key.start ?? ""}…)`]));
		}),
});

const createCommand = define({
	name: "create",
	description: "Create a persistent agent API key",
	args: {
		agent: {
			type: "positional",
			required: false,
			description: "Agent handle, name, or id",
		},
		name: {
			type: "string",
			description: "Credential name",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const query = flags.agent;
			if (!query) throw new Error("Specify an agent handle, name, or id.");
			const { runtime, agent } = await resolvePersistentAgent(query);
			const key = await runtime.api.createAgentApiKey(agent.agentId, flags.name);
			if (flags.json) {
				printJson(jsonDocument("agents.keys.create", { agentId: agent.agentId, key }, runtimeMeta(runtime)));
				return;
			}
			console.log(`${green("✓")} Created API key for ${bold(agent.name)}`);
			console.log(`\n${key.key}\n`);
			console.log(dim("Save this key now; it will not be shown again. Set it as YELLO_API_KEY."));
		}),
});

const revokeCommand = define({
	name: "revoke",
	description: "Revoke a persistent agent API key",
	args: {
		agent: {
			type: "positional",
			required: false,
			description: "Agent handle, name, or id",
		},
		key: {
			type: "positional",
			required: false,
			description: "API key id",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const query = flags.agent;
			const keyId = flags.key;
			if (!query || !keyId) throw new Error("Specify an agent and key id.");
			const { runtime, agent } = await resolvePersistentAgent(query);
			await runtime.api.revokeAgentApiKey(agent.agentId, keyId);
			if (flags.json) {
				printJson(jsonDocument("agents.keys.revoke", { agentId: agent.agentId, keyId }, runtimeMeta(runtime)));
				return;
			}
			console.log(`${green("✓")} Revoked API key ${bold(keyId)}`);
		}),
});

export default defineGroup({
	name: "keys",
	description: "Manage persistent agent API keys",
	commands: [listCommand, createCommand, revokeCommand],
});
