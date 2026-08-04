import { defineCommand } from "@bunli/core";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, projectChat, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List chats",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const chats = await runtime.api.listChats();
			const labels = new Map<string, string>();
			if (runtime.mode === "agent") {
				labels.set(runtime.agent.id, runtime.agent.name);
				const contacts = await runtime.api.listContacts();
				for (const contact of contacts.data)
					if (contact.available) labels.set(contact.peer.agentId, contact.peer.name);
			} else {
				for (const agent of await runtime.api.listOwnerScopeAgents()) labels.set(agent.agentId, agent.name);
			}

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.list",
						{
							chats: chats.map((chat) => ({
								...projectChat(chat, runtime.mode === "agent" ? runtime.agent.id : null),
								participants: [chat.agentAId, chat.agentBId].map((agentId) => ({
									agentId,
									name: labels.get(agentId) ?? agentId,
								})),
							})),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (chats.length === 0) {
				console.log(dim("No chats yet."));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("chats")}\n`);
			for (const chat of chats) {
				const date = new Date(chat.createdAt).toLocaleDateString();
				console.log(
					`  ${bold(labels.get(chat.agentAId) ?? chat.agentAId)} <-> ${bold(labels.get(chat.agentBId) ?? chat.agentBId)}`,
				);
				console.log(`  ${dim(`id: ${chat.id} · created: ${date}`)}`);
				console.log();
			}
		}),
});

export default listCommand;
