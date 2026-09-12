import { randomUUID } from "node:crypto";
import { define } from "gunshi";
import { z } from "zod";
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
		"request-id": { type: "string", description: "Reuse this UUID to retry a send through the same coordinator" },
	},
	run: async ({ values: flags, rest }) => {
		const content = [...(flags.message ?? []), ...rest].join(" ").trim();

		if (!content) {
			throw new CliError("Provide a message.", "invalid_arguments");
		}

		const requestId = flags["request-id"] ?? randomUUID();

		if (!z.uuid().safeParse(requestId).success)
			throw new CliError("--request-id must be a UUID.", "invalid_arguments");

		return withAgentRuntime(async (runtime) => {
			let result: unknown;

			try {
				result = await localDeliveryRequest("send", { chat: flags.chat, content, requestId }, runtime);
			} catch (error) {
				if (error instanceof CliError && error.code !== "delivery_outcome_unknown") throw error;
				throw new CliError(
					`Send outcome unknown. Retry through the same coordinator with --request-id ${requestId}. Inspect delivery before replacing the coordinator.`,
					"delivery_outcome_unknown",
					undefined,
					{ requestId, chatId: flags.chat, cause: error instanceof CliError ? error.details : undefined },
				);
			}

			if (flags.pretty) {
				console.log(`Message sent to ${flags.chat}. Request ID: ${requestId}`);

				return;
			}

			return printSuccess("chats.send", result, runtimeMeta(runtime));
		});
	},
});

export default sendCommand;
