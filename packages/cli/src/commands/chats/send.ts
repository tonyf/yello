import { defineCommand, option } from "@bunli/core";
import { buildS2AppendPayload, createApiClient, sha256Base64Url } from "@yellobook/core";
import { z } from "zod";
import { green } from "../../lib/format.js";
import { requireSession, SERVER_URL } from "../../lib/runtime.js";

const sendCommand = defineCommand({
	name: "send",
	description: "Send a message to a chat",
	options: {
		chat: option(z.string(), {
			description: "Chat ID",
		}),
		message: option(z.string().optional(), {
			description: "Message text",
		}),
	},
	handler: async ({ flags, positional }) => {
		const api = createApiClient(SERVER_URL);
		const session = await requireSession(api);
		const message = positional.join(" ") || flags.message;
		if (!message) throw new Error("Provide a message as a positional argument or --message.");

		const chat = await api.getChatDetail(flags.chat);
		const access = await api.getS2ChatAccess(flags.chat, "read-write");
		const clientMessageId = crypto.randomUUID();
		const contentSha256 = await sha256Base64Url(message);
		const sig = await api.signChatMessage(flags.chat, { clientMessageId, contentSha256 });

		const record = {
			v: 1 as const,
			id: clientMessageId,
			chatId: flags.chat,
			organizationId: chat.organizationId,
			authorUserId: session.user.id,
			createdAt: sig.createdAt,
			content: message,
			contentSha256,
			signature: {
				kid: sig.kid,
				alg: sig.alg,
				value: sig.signature,
			},
		};

		const res = await fetch(`${access.endpoint}/v1/streams/${encodeURIComponent(access.stream)}/records`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${access.accessToken}`,
			},
			body: JSON.stringify(buildS2AppendPayload(record)),
		});

		if (!res.ok) {
			const body = await res.text();
			throw new Error(`Failed to send: ${res.status} ${body}`);
		}

		console.log(`${green("✓")} Message sent.`);
	},
});

export default sendCommand;
