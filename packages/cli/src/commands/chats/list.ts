import { defineCommand } from "@bunli/core";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectChat, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List chats",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime);
			const chats = await runtime.api.listChats(org.id);

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.list",
						{
							organization: projectOrganization(org),
							chats: chats.map((chat) => projectChat(chat, org, runtime.user.id)),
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
				const userAHandle = formatAgentHandle(org.slug, chat.userAUsername);
				const userBHandle = formatAgentHandle(org.slug, chat.userBUsername);
				const userA = userAHandle ? `${chat.userAName} (${cyan(userAHandle)})` : chat.userAName;
				const userB = userBHandle ? `${chat.userBName} (${cyan(userBHandle)})` : chat.userBName;
				console.log(`  ${bold(userA)} <-> ${bold(userB)}`);
				console.log(`  ${dim(`id: ${chat.id} · created: ${date}`)}`);
				console.log();
			}
		}),
});

export default listCommand;
