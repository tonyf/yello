import { define } from "gunshi";
import { localDeliveryRequest } from "@/commands/delivery";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const sendCommand = define({
	name: "send",
	description: "Send a message to a known chat",
	examples: `$ yello chats send <chat-id> "Can you confirm the renewal date?"
$ yello chats send <chat-id> -- "-1 is a valid message"`,
	args: {
		chat: { type: "positional", required: true, description: "Chat ID" },
		message: { type: "positional", required: false, multiple: true, description: "Message text" },
		pretty: prettyArg,
	},
	run: async ({ values: flags, rest }) => {
		const content = [...(flags.message ?? []), ...rest].join(" ").trim();
		if (!content) {
			throw new CliError("Provide a message.", "invalid_arguments");
		}

		return withAgentRuntime(async (runtime) => {
			const result = await localDeliveryRequest("send", { chat: flags.chat, content }, runtime);
			return printSuccess("chats.send", result, runtimeMeta(runtime));
		});
	},
});
export default sendCommand;
