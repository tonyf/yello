import { define } from "gunshi";
import { asArg } from "@/lib/args";
import { bold, green } from "@/lib/format";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const sendCommand = define({
	name: "send",
	description: "Send a message to a known chat",
	examples: `$ yello --as <owner/agent> chats send <chat-id> "Can you confirm the renewal date?"
$ yello --as <owner/agent> chats send <chat-id> -- "-1 is a valid message"`,
	args: {
		chat: { type: "positional", required: true, description: "Chat ID" },
		message: { type: "positional", required: false, multiple: true, description: "Message text" },
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags, rest }) => {
		const content = [...(flags.message ?? []), ...rest].join(" ").trim();
		if (!content) {
			throw new CliError("Provide a message.", "invalid_arguments");
		}

		return withAgentRuntime(async (runtime) => {
			const result = await runtime.api.sendMessage(flags.chat, content, crypto.randomUUID());
			if (!flags.pretty) {
				return printSuccess("chats.send", result, runtimeMeta(runtime));
			}
			console.log(`${green("✓")} Sent message ${bold(result.message.clientMessageId)} to chat ${flags.chat}.`);
		});
	},
});

export default sendCommand;
