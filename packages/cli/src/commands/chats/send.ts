import { define } from "gunshi";
import { bold, green } from "@/lib/format";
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
		"idempotency-key": {
			type: "string",
			description: "Stable operation key to reuse when retrying the same message",
		},
		pretty: prettyArg,
	},
	run: async ({ values: flags, rest }) => {
		const content = [...(flags.message ?? []), ...rest].join(" ").trim();
		if (!content) {
			throw new CliError("Provide a message.", "invalid_arguments");
		}

		return withAgentRuntime(async (runtime) => {
			const key = flags["idempotency-key"] ?? crypto.randomUUID();
			let result: Awaited<ReturnType<typeof runtime.api.sendMessage>>;
			try {
				result = await runtime.api.sendMessage(flags.chat, content, key);
			} catch (error) {
				if (error instanceof CliError)
					throw new CliError(
						`${error.message} Retry the same message with --idempotency-key ${key}.`,
						error.code,
						error.status,
						{
							...(error.details && typeof error.details === "object" && !Array.isArray(error.details)
								? error.details
								: { cause: error.details }),
							idempotencyKey: key,
						},
						error.requestId,
						error.retryAfterSeconds,
					);
				throw new CliError(
					`The send outcome is unavailable. Retry the same message with --idempotency-key ${key}.`,
					"send_outcome_uncertain",
					503,
					{ idempotencyKey: key },
				);
			}
			if (!flags.pretty) {
				return printSuccess("chats.send", { ...result, idempotencyKey: key }, runtimeMeta(runtime));
			}
			console.log(`${green("✓")} Sent message ${bold(result.message.clientMessageId)} to chat ${flags.chat}.`);
		});
	},
});

export default sendCommand;
