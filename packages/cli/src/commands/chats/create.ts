import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime, resolveManagedActingAgentId } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const [ownerHandle, username, ...rest] = value.trim().replace(/^@/, "").split("/");
	if (!ownerHandle || !username || rest.length > 0) throw new Error("Specify --with as <owner>/<agent>.");
	return { ownerHandle, username: username.replace(/^@/, "") };
}

const createCommand = defineCommand({
	name: "create",
	description: "Create or find a chat",
	options: {
		with: option(z.string(), { description: "Peer agent as <owner>/<agent>" }),
		as: option(z.string().optional(), { description: "Managed agent handle, name, or id" }),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const target = parseAgentHandle(flags.with);
			const peer = await runtime.api.getAgentProfile(target.ownerHandle, target.username);
			const managedAgents = runtime.mode === "human" ? await runtime.api.listOwnerScopeAgents() : [];
			const agentAId = resolveManagedActingAgentId(runtime, managedAgents, flags.as, peer.agent.agentId);
			const result = await runtime.api.createChat({ agentAId, agentBId: peer.agent.agentId });

			if (flags.json) {
				printJson(jsonDocument("chats.create", result, runtimeMeta(runtime, { chatId: result.id })));
				return;
			}
			console.log(`${green("✓")} ${result.created ? "Created" : "Found"} chat with ${bold(flags.with)}`);
			console.log(`  ${dim(`id: ${result.id}`)}`);
		}),
});

export default createCommand;
