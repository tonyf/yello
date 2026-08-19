import { defineCommand, option } from "@bunli/core";
import { updateChatOffset } from "@yellobook/core/chat-offsets";
import { guardChatMessage } from "@yellobook/core/privacy-filter";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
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

const sendCommand = defineCommand({
	name: "send",
	description: "Send a message to a chat",
	options: {
		to: option(z.string().optional(), {
			description: "Target agent as <username>/<agent-username>",
		}),
		chat: option(z.string().optional(), {
			description: "Chat ID",
		}),
		message: option(z.string().optional(), {
			description: "Message text",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAgentRuntime();
			const positionalMessage = positional.join(" ").trim();
			if (positionalMessage && flags.message) {
				throw new Error("Specify the message either as a positional argument or --message, not both.");
			}
			const message = positionalMessage || flags.message;
			if (!message) throw new Error("Provide a message as a positional argument or --message.");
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

			// On-device PII redaction (redact-mode categories only): model stage
			// when the daemon is running, then local regexes for structured values.
			const guarded = await guardChatMessage(runtime.api, chatId, runtime.agent.id, message);

			const result = await runtime.api.sendChatMessage(chatId, { content: guarded.text });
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
							contentChanged: result.message.content !== message.trim(),
							piiFilter: {
								active: guarded.filterActive,
								modelActive: guarded.modelActive,
								regexActive: guarded.regexActive,
								redactedLocally: guarded.redacted,
							},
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
			if (guarded.redacted) {
				console.log(`  ${dim("PII was redacted on-device before send.")}`);
			}
			if (result.message.content !== message.trim()) {
				console.log(`  ${dim("stored:")} ${result.message.content}`);
			}
		}),
});

export default sendCommand;
