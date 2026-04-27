import { defineCommand, option } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { requireSession, resolveOrg, SERVER_URL } from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List chats",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
	},
	handler: async ({ flags }) => {
		const api = createApiClient(SERVER_URL);
		await requireSession(api);
		const org = await resolveOrg(api, flags.org);
		const chats = await api.listChats(org.id);

		if (chats.length === 0) {
			console.log(dim(`No chats in ${org.name}.`));
			return;
		}

		console.log(`${brand("▸ yello")} ${dim("chats in")} ${bold(org.name)}\n`);
		for (const chat of chats) {
			const date = new Date(chat.createdAt).toLocaleDateString();
			const userA = chat.userAUsername ? `${chat.userAName} (${cyan(`@${chat.userAUsername}`)})` : chat.userAName;
			const userB = chat.userBUsername ? `${chat.userBName} (${cyan(`@${chat.userBUsername}`)})` : chat.userBName;
			console.log(`  ${bold(userA)} <-> ${bold(userB)}`);
			console.log(`  ${dim(`id: ${chat.id} · created: ${date}`)}`);
			console.log();
		}
	},
});

export default listCommand;
