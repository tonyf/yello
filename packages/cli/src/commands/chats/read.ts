import { ApiError, type Chat, type ChatMessage, type ChatStreamEvent, type OwnerScopeAgent } from "@yellobook/core";
import { getChatOffset, updateChatOffset } from "@yellobook/core/chat-offsets";
import { define } from "gunshi";
import { boundedNumber } from "../../lib/args.js";
import { bold, dim, red } from "../../lib/format.js";
import { jsonDocument, jsonEvent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, printJsonLine, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const readCommand = define({
	name: "read",
	description: "Read messages from a chat",
	examples: `# Read unread messages from the agent cursor
$ yello chats read --chat <chat-id> --unread --all
# Stream new messages as NDJSON for an agent loop
$ yello chats read --chat <chat-id> --follow --json
# Rebuild agent state from the full chat stream
$ yello chats read --chat <chat-id> --from 0 --all`,
	args: {
		chat: {
			type: "string",
			description: "Chat ID",
			required: true,
		},
		from: {
			type: "number",
			description: "First sequence number",
			parse: boundedNumber("from", { min: 0, integer: true }),
			conflicts: "after",
		},
		after: {
			type: "number",
			description: "Resume after a sequence number",
			parse: boundedNumber("after", { min: 0, integer: true }),
		},
		unread: {
			type: "boolean",
			description: "Start after the delegated agent cursor",
			default: false,
		},
		limit: {
			type: "number",
			description: "Messages to print",
			default: 40,
			parse: boundedNumber("limit", { min: 1, max: 500, integer: true }),
		},
		all: {
			type: "boolean",
			description: "Print all available messages",
			default: false,
		},
		follow: {
			type: "boolean",
			description: "Continue streaming",
			default: false,
		},
		checkpoint: {
			type: "boolean",
			description: "Use the local delegated-agent checkpoint (disable with `--no-checkpoint`)",
			default: true,
			negatable: true,
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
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

			// Follow mode is a long-lived attachment: reattach after every stream end
			// and exit only on Ctrl-C or a terminal auth/not-found error. Transient
			// failures back off exponentially; a close that delivered nothing gets a
			// short pause so a misbehaving server cannot hot-loop the client.
			if (flags.follow) {
				let nextStartIdx = startIdx;
				let failures = 0;
				for (;;) {
					let delivered = false;
					try {
						for await (const event of runtime.api.readChatMessages(chat.id, { startIdx: nextStartIdx })) {
							delivered = true;
							failures = 0;
							// Emit before advancing: a failed print must re-deliver the event on
							// reattach, never record it as consumed.
							printEvent(event, labels, flags.json, runtimeMeta(runtime, { chatId: chat.id }));
							nextStartIdx = event.seqNum + 1;
							if (viewerAgentId && flags.checkpoint) updateChatOffset(chat.id, viewerAgentId, event.seqNum);
						}
					} catch (error) {
						if (error instanceof ApiError && [401, 403, 404].includes(error.status)) throw error;
						failures += 1;
						await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 2 ** (failures - 1) * 1000)));
						continue;
					}
					if (!delivered) await new Promise((resolve) => setTimeout(resolve, 1000));
				}
			}

			const events: ChatStreamEvent[] = [];
			let nextStartIdx = startIdx;
			for (;;) {
				const page = await runtime.api.listChatMessages(chat.id, { startIdx: nextStartIdx });
				for (const event of page.data) {
					if (viewerAgentId && flags.checkpoint) updateChatOffset(chat.id, viewerAgentId, event.seqNum);
					events.push(event);
				}
				const last = page.data.at(-1);
				if (!last || last.seqNum + 1 >= page.tail.seqNum) break;
				nextStartIdx = last.seqNum + 1;
			}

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
