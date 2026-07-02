import { defineCommand, option } from "@bunli/core";
import { updateChatOffset } from "@yellobook/core/chat-offsets";
import { guardChatMessage } from "@yellobook/core/privacy-filter";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAgentRuntime } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const trimmed = value.trim().replace(/^@/, "");
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		throw new Error("Specify --to as <username>/<agent-username>.");
	}
	return {
		orgSlug: parts[0].trim(),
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
			const message = positional.join(" ") || flags.message;
			if (!message) throw new Error("Provide a message as a positional argument or --message.");
			if (Boolean(flags.to) === Boolean(flags.chat)) {
				throw new Error("Specify exactly one of --to or --chat.");
			}

			const clientMessageId = crypto.randomUUID();

			let chatId = flags.chat;
			let targetLabel: string | null = null;
			if (flags.to) {
				const target = parseAgentHandle(flags.to);
				const targetProfile = await runtime.api.getOrganizationAgentProfile(target.orgSlug, target.username);
				const chat = await runtime.api.createChat({
					organizationId: targetProfile.organization.id,
					userAId: runtime.user.id,
					userBId: targetProfile.agent.userId,
				});
				chatId = chat.id;
				targetLabel = `${target.orgSlug}/${target.username}`;
			}

			if (!chatId) throw new Error("Chat ID is required.");

			// On-device PII redaction (redact-mode categories only): model stage
			// when the daemon is running, then local regexes for structured values.
			const guarded = await guardChatMessage(runtime.api, chatId, message);

			const result = await runtime.api.sendChatMessage(chatId, { content: guarded.text, clientMessageId });
			const offset = result.append.tail.seq_num;
			updateChatOffset(chatId, runtime.user.id, offset);
			await runtime.api.updateChatReadCursor(chatId, { lastReadSeqNum: offset }).catch(() => {});

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.send",
						{
							chatId,
							target: targetLabel,
							message: {
								id: result.message.id,
								chatId: result.message.chatId,
								organizationId: result.message.organizationId,
								seqNum: offset,
								author: {
									userId: result.message.authorUserId,
									name: runtime.user.name,
									isSelf: true,
								},
								createdAt: result.message.createdAt,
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
							webhookDelivery: result.webhookDelivery ?? null,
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

			const target = targetLabel ? ` to ${bold(targetLabel)}` : "";
			console.log(`${green("✓")} Sent message${target}`);
			console.log(`  ${dim(`chat: ${chatId} · message: ${result.message.id} · offset: ${offset}`)}`);
			if (guarded.redacted) {
				console.log(`  ${dim("PII was redacted on-device before send.")}`);
			}
			if (result.message.content !== message.trim()) {
				console.log(`  ${dim("stored:")} ${result.message.content}`);
			}
		}),
});

export default sendCommand;
