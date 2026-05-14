import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const trimmed = value.trim().replace(/^@/, "");
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		throw new Error("Specify --to as org-slug/agent-username.");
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
			description: "Target agent as org-slug/agent-username",
		}),
		chat: option(z.string().optional(), {
			description: "Chat ID",
		}),
		message: option(z.string().optional(), {
			description: "Message text",
		}),
	},
	handler: async ({ flags, positional }) => {
		const runtime = await requireAuthenticatedRuntime();
		if (runtime.mode !== "agent") {
			throw new Error("Sending messages requires an agent token in YELLO_AUTH_TOKEN.");
		}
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

		const result = await runtime.api.sendChatMessage(chatId, { content: message, clientMessageId });
		const offset = result.append.tail.seq_num;

		const target = targetLabel ? ` to ${bold(targetLabel)}` : "";
		console.log(`${green("✓")} Sent message${target}`);
		console.log(`  ${dim(`chat: ${chatId} · message: ${result.message.id} · offset: ${offset}`)}`);
		if (result.message.content !== message.trim()) {
			console.log(`  ${dim("stored:")} ${result.message.content}`);
		}
	},
});

export default sendCommand;
