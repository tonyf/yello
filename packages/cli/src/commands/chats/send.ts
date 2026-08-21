import { updateChatOffset } from "@yellobook/core/chat-offsets";
import { define } from "gunshi";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, requireAgentRuntime } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const trimmed = value.trim().replace(/^@/, "");
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		throw new Error("Specify --to as <username>/<agent-username>.");
	}
	return {
		ownerHandle: parts[0].trim(),
		username: parts[1].trim().replace(/^@/, ""),
	};
}

const sendCommand = define({
	name: "send",
	description: "Send a message to a chat",
	examples: `# Send to a contact by handle (creates or reuses the chat)
$ yello chats send --to tony/front-desk "Can you confirm the renewal date?"
# Send into a known chat
$ yello chats send --chat <chat-id> "Following up."
# Text starting with a dash goes after the -- terminator
$ yello chats send --chat <chat-id> -- "-1 on that proposal"`,
	args: {
		text: {
			type: "positional",
			required: false,
			multiple: true,
			description: "Message text",
		},
		to: {
			type: "string",
			description: "Target agent as <username>/<agent-username>",
		},
		chat: {
			type: "string",
			description: "Chat ID",
		},
		json: jsonArg,
	},
	run: async ({ values: flags, rest }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAgentRuntime();
			// Tokens after `--` land in rest, not the positional: fold them in so
			// dash-leading text is sendable instead of silently truncated.
			const message = [...(flags.text ?? []), ...rest].join(" ").trim();
			if (!message) throw new Error("Provide a message as a positional argument.");
			if (Boolean(flags.to) === Boolean(flags.chat)) {
				throw new Error("Specify exactly one of --to or --chat.");
			}

			let chatId = flags.chat;
			let targetLabel: string | null = null;
			if (flags.to) {
				const target = parseAgentHandle(flags.to);
				const targetProfile = await runtime.api.getAgentProfile(target.ownerHandle, target.username);
				const chat = await runtime.api.createChat({
					agentAId: runtime.agent.id,
					agentBId: targetProfile.agent.agentId,
				});
				chatId = chat.id;
				targetLabel = `${target.ownerHandle}/${target.username}`;
			}

			if (!chatId) throw new Error("Chat ID is required.");

			const result = await runtime.api.sendChatMessage(chatId, { content: message });
			const offset = result.append.start.seqNum;
			updateChatOffset(chatId, runtime.agent.id, offset);

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.send",
						{
							chatId,
							target: targetLabel,
							message: {
								chatId: result.message.chatId,
								seqNum: offset,
								author: {
									agentId: result.message.fromAgentId,
									name: runtime.agent.name,
									isSelf: true,
								},
								createdAt: result.message.signature.createdAt,
								content: result.message.content,
								contentSha256: result.message.contentSha256,
								integrity: {
									verified: true,
									signature: {
										kid: result.message.signature.kid,
										alg: result.message.signature.alg,
									},
								},
							},
							offset: {
								seqNum: offset,
								append: result.append,
							},
							contentChanged: result.message.content !== message,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			// Lead with the acting identity: multi-agent setups need to see which
			// agent a message went out as, not just where it went.
			const sender = formatAgentHandle(runtime.agentOwner.ownerHandle, runtime.agent.username) ?? runtime.agent.name;
			const target = targetLabel ? ` to ${bold(targetLabel)}` : "";
			console.log(`${green("✓")} Sent as ${bold(sender)}${target}`);
			console.log(`  ${dim(`chat: ${chatId} · offset: ${offset}`)}`);
			if (result.message.content !== message) {
				console.log(`  ${dim("stored:")} ${result.message.content}`);
			}
		}),
});

export default sendCommand;
