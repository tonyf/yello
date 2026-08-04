import { defineCommand, option } from "@bunli/core";
import type { Chat, ChatMessage, ChatStreamEvent, OwnerScopeAgent } from "@yellobook/core";
import { getChatOffset, updateChatOffset } from "@yellobook/core/chat-offsets";
import { z } from "zod";
import { bold, dim, red } from "../../lib/format.js";
import { jsonDocument, jsonEvent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, printJsonLine, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const readCommand = defineCommand({
	name: "read",
	description: "Read messages from a chat",
	options: {
		chat: option(z.string(), { description: "Chat ID" }),
		from: option(z.coerce.number().int().min(0).optional(), { description: "First sequence number" }),
		after: option(z.coerce.number().int().min(0).optional(), { description: "Resume after a sequence number" }),
		unread: option(z.boolean().default(false), { description: "Start after the delegated agent cursor" }),
		limit: option(z.coerce.number().int().min(1).max(500).default(40), { description: "Messages to print" }),
		all: option(z.boolean().default(false), { description: "Print all available messages" }),
		follow: option(z.boolean().default(false), { description: "Continue streaming" }),
		checkpoint: option(z.boolean().default(true), { description: "Use the local delegated-agent checkpoint" }),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			if (flags.from !== undefined && flags.after !== undefined)
				throw new Error("Use only one of --from or --after.");
			if (flags.unread && (flags.from !== undefined || flags.after !== undefined)) {
				throw new Error("Use --unread without --from or --after.");
			}

			const runtime = await requireAuthenticatedRuntime();
			const chats = await runtime.api.listChats();
			const chat = chats.find((candidate) => candidate.id === flags.chat);
			if (!chat) throw new Error("Chat not found");
			if (runtime.mode === "human") await runtime.api.getChat(chat.id);

			const viewerAgentId = runtime.mode === "agent" ? runtime.agent.id : null;
			const checkpoint = viewerAgentId && flags.checkpoint ? getChatOffset(chat.id, viewerAgentId) : null;
			const cursor = flags.unread && runtime.mode === "agent" ? await runtime.api.getChatCursor(chat.id) : null;
			const startIdx =
				flags.from ??
				(flags.after !== undefined
					? flags.after + 1
					: Math.max(checkpoint ?? -1, cursor?.cursor.lastReadSeqNum ?? -1) + 1);
			const labels = await participantLabels(runtime, chat);
			const abortController = new AbortController();
			let idleTimer: ReturnType<typeof setTimeout> | null = null;
			const events: ChatStreamEvent[] = [];
			const resetIdle = () => {
				if (flags.follow) return;
				if (idleTimer) clearTimeout(idleTimer);
				idleTimer = setTimeout(() => abortController.abort(), 750);
			};
			resetIdle();

			try {
				for await (const event of runtime.api.readChatMessages(chat.id, {
					startIdx,
					signal: abortController.signal,
				})) {
					resetIdle();
					if (viewerAgentId && flags.checkpoint) updateChatOffset(chat.id, viewerAgentId, event.seqNum);
					if (flags.follow) printEvent(event, labels, flags.json, runtimeMeta(runtime, { chatId: chat.id }));
					else events.push(event);
				}
			} catch (error) {
				if (!abortController.signal.aborted) throw error;
			}
			if (idleTimer) clearTimeout(idleTimer);
			if (flags.follow) return;

			const selected = flags.all ? events : events.slice(-flags.limit);
			if (flags.json) {
				printJson(jsonDocument("chats.read", { chatId: chat.id, events: selected }, runtimeMeta(runtime)));
				return;
			}
			for (const event of selected) printEvent(event, labels, false, {});
		}),
});

async function participantLabels(runtime: Awaited<ReturnType<typeof requireAuthenticatedRuntime>>, chat: Chat) {
	const labels = new Map<string, string>();
	if (runtime.mode === "human") {
		const agents = await runtime.api.listOwnerScopeAgents();
		for (const agent of agents) labels.set(agent.agentId, agent.name);
		for (const participant of [chat.agentAId, chat.agentBId]) {
			if (!agents.some((agent: OwnerScopeAgent) => agent.agentId === participant)) continue;
			const contacts = await runtime.api.listContacts({ agentId: participant });
			for (const contact of contacts.data)
				if (contact.available) labels.set(contact.peer.agentId, contact.peer.name);
		}
	} else {
		labels.set(runtime.agent.id, runtime.agent.name);
		const contacts = await runtime.api.listContacts();
		for (const contact of contacts.data) if (contact.available) labels.set(contact.peer.agentId, contact.peer.name);
	}
	return labels;
}

function printEvent(event: ChatStreamEvent, labels: Map<string, string>, json: boolean, meta: Record<string, unknown>) {
	if (json) {
		printJsonLine(jsonEvent("chat.message", event, meta));
		return;
	}
	if (event.type === "invalid") {
		console.log(`${dim(`#${event.seqNum}`)} ${red("invalid message")}`);
		return;
	}
	if (event.type !== "message") return;
	printMessage(event.seqNum, event.message, labels);
}

function printMessage(seqNum: number, message: ChatMessage, labels: Map<string, string>) {
	const author = labels.get(message.fromAgentId) ?? message.fromAgentId;
	const time = new Date(message.signature.createdAt).toLocaleTimeString();
	console.log(`${dim(`#${seqNum}`)} ${bold(author)} ${dim(time)}`);
	console.log(message.content);
}

export default readCommand;
