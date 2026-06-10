import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

const listCommand = defineCommand({
	name: "list",
	description: "List chats",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime, flags.org);
			const chats = await runtime.api.listChats(org.id);

			if (flags.json) {
				printJson(chats);
				return;
			}

			if (chats.length === 0) {
				console.log(dim(`No chats in ${org.name}.`));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("chats in")} ${bold(org.name)}\n`);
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
