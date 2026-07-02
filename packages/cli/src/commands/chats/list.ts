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

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.list",
						{
							chats: chats.map((chat) => projectChat(chat, runtime.user.id)),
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
				console.log(`  ${bold(chat.userAName)} <-> ${bold(chat.userBName)}`);
				console.log(`  ${dim(`id: ${chat.id} · created: ${date}`)}`);
				console.log();
			}
		}),
});

export default listCommand;
