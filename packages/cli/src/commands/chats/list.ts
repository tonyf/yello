import { define } from "gunshi";
import { boundedNumber } from "../../lib/args.js";
import { bold, dim } from "../../lib/format.js";
import { prettyArg, printSuccess } from "../../lib/json-output.js";
import { runtimeMeta, withAgentRuntime } from "../../lib/runtime.js";

const listCommand = define({
	name: "list",
	description: "List chats for this agent",
	args: {
		page: { type: "number", default: 1, parse: boundedNumber("page", { min: 1, integer: true }) },
		limit: {
			type: "number",
			default: 20,
			parse: boundedNumber("limit", { min: 1, max: 100, integer: true }),
		},
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const result = await runtime.api.chats({ page: flags.page, pageSize: flags.limit });
			if (!flags.pretty) {
				return printSuccess("chats.list", result, runtimeMeta(runtime));
			}

			if (result.data.length === 0) {
				console.log(dim("No chats."));
				return;
			}

			for (const chat of result.data) {
				const peer = chat.agentAId === runtime.agent.id ? chat.agentB : chat.agentA;
				console.log(`${bold(peer.name)} (${peer.username})`);
				console.log(dim(`  chat: ${chat.id} · created: ${new Date(chat.createdAt).toLocaleString()}`));
			}
			if (result.pagination.hasMore) {
				console.log(dim(`Continue with --page ${result.pagination.page + 1}.`));
			}
		}),
});

export default listCommand;
