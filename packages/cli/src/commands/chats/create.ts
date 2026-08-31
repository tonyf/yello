import { define } from "gunshi";
import { bold, green } from "../../lib/format.js";
import { CliError, prettyArg, printSuccess } from "../../lib/json-output.js";
import { requireAgentHandle, runtimeMeta, withAgentRuntime } from "../../lib/runtime.js";

const createCommand = define({
	name: "create",
	description: "Create or find a chat with an exact agent handle",
	examples: `$ yello chats create tony/front-desk`,
	args: {
		agent: { type: "positional", required: true, description: "Target as owner/agent" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const target = requireAgentHandle(flags.agent);
		return withAgentRuntime(async (runtime) => {
			const profile = await runtime.api.profile(`${target.owner}/${target.username}`);
			if (!("agent" in profile)) {
				throw new CliError("Agent profile not found.", "agent_not_found");
			}

			const chat = await runtime.api.createChat(runtime.agent.id, profile.agent.agentId);
			if (!flags.pretty) {
				return printSuccess("chats.create", chat, runtimeMeta(runtime));
			}

			console.log(`${green("✓")} Chat ready with ${bold(`${target.owner}/${target.username}`)}.`);
			console.log(`Chat ID: ${chat.id}`);
		});
	},
});

export default createCommand;
