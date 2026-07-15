import { defineCommand, option } from "@bunli/core";
import {
	type Chat,
	type ChatPiiRevealsResponse,
	consumeS2SseText,
	createPiiRevealResolver,
	isChatControlS2Record,
	type S2Batch,
	type S2ChatAccess,
	type VerifiedChatMessage,
	verifyChatMessageRecord,
} from "@yellobook/core";
import { getChatOffset, updateChatOffset } from "@yellobook/core/chat-offsets";
import { z } from "zod";
import { bold, cyan, dim, red } from "../../lib/format.js";
import { jsonDocument, jsonEvent, projectChat, projectVerifiedMessage, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, printJsonLine, withJsonErrors } from "../../lib/json-output.js";
import { startChatFollowPresence } from "../../lib/presence.js";
import {
	type AuthenticatedRuntime,
	requireAuthenticatedRuntime,
	resolveManagedActingAgentUserId,
} from "../../lib/runtime.js";

export function resolveDirectChatViewerUserId(
	runtime: AuthenticatedRuntime,
	agents: Awaited<ReturnType<AuthenticatedRuntime["api"]["listOwnerScopeAgents"]>>,
	chat: Pick<Chat, "userAId" | "userBId">,
	requested?: string,
) {
	const participantIds = new Set([chat.userAId, chat.userBId]);
	const managedParticipants = agents.filter((agent) => participantIds.has(agent.userId));
	return resolveManagedActingAgentUserId(runtime, managedParticipants, requested);
}

function parseAgentHandle(value: string) {
	const trimmed = value.trim().replace(/^@/, "");
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		throw new Error("Specify --with as <username>/<agent-username>.");
	}
	return {
		ownerHandle: parts[0].trim(),
		username: parts[1].trim().replace(/^@/, ""),
	};
}

function formatTime(value: string) {
	return new Date(value).toLocaleString([], {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

type MessageContentResolver = {
	resolve(content: string): Promise<string>;
};

export function createHumanReadablePiiResolver(fetchReveals: () => Promise<ChatPiiRevealsResponse>) {
	return createPiiRevealResolver(fetchReveals, {
		value: cyan,
		placeholder: dim,
	});
}

export async function resolveHumanReadableMessageContent(
	message: VerifiedChatMessage,
	resolver: MessageContentResolver,
) {
	if (!message.isValid) return message.content;
	return resolver.resolve(message.content);
}

export function readCursorForChatViewer(chat: Pick<Chat, "readCursors">, viewerUserId: string) {
	return chat.readCursors?.[viewerUserId] ?? null;
}

export function readCursorUpdateForViewer(authenticatedUserId: string, viewerUserId: string, lastReadSeqNum: number) {
	return {
		lastReadSeqNum,
		...(viewerUserId === authenticatedUserId ? {} : { readerUserId: viewerUserId }),
	};
}

function printMessage(
	message: VerifiedChatMessage,
	labels: {
		currentUserId: string;
		userAId: string;
		userAName: string;
		userBName: string;
	},
	content = message.content,
) {
	if (!message.isValid) {
		console.log(`${dim(`#${message.seqNum}`)} ${red("invalid")} ${dim(message.invalidReason ?? "Invalid message")}`);
		return;
	}

	const isMe = message.authorUserId === labels.currentUserId;
	const author =
		message.authorUserId === labels.userAId
			? labels.userAName
			: message.authorUserId === labels.currentUserId
				? "You"
				: labels.userBName;
	const name = isMe ? "You" : author;
	console.log(`${dim(`#${message.seqNum}`)} ${bold(name)} ${dim(formatTime(message.createdAt))}`);
	console.log(content);
}

function shouldKeepMessage(message: VerifiedChatMessage, chat: { id: string }) {
	return !message.isValid || message.chatId === chat.id;
}

async function verifyBatch(batch: S2Batch, access: S2ChatAccess, chat: { id: string }) {
	// chat.control records are cache-invalidation signals for interactive clients, not thread content.
	const messageRecords = batch.records.filter((record) => !isChatControlS2Record(record));
	const verified = await Promise.all(
		messageRecords.map((record) => verifyChatMessageRecord(record, access.verificationJwk)),
	);
	return verified
		.map((message) => {
			if (shouldKeepMessage(message, chat)) return message;
			return {
				...message,
				isValid: false as const,
				invalidReason: "Message is for a different chat",
			};
		})
		.filter((message) => message.seqNum >= 0);
}

async function readMessages(input: {
	access: S2ChatAccess;
	chat: { id: string };
	seqNum: number;
	follow: boolean;
	limit: number | null;
	abortController?: AbortController;
	onInitialMessages: (messages: VerifiedChatMessage[]) => void | Promise<void>;
	onFollowMessage: (message: VerifiedChatMessage) => void | Promise<void>;
}) {
	const abortController = input.abortController ?? new AbortController();
	const url = `${input.access.endpoint}/v1/streams/${encodeURIComponent(input.access.stream)}/records?seq_num=${input.seqNum}&clamp=true`;
	const res = await fetch(url, {
		headers: {
			Accept: "text/event-stream",
			Authorization: `Bearer ${input.access.accessToken}`,
		},
		signal: abortController.signal,
	});

	if (!res.ok || !res.body) {
		const body = await res.text().catch(() => "");
		throw new Error(body || `S2 read failed with ${res.status}`);
	}

	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let initialTailSeq: number | null = null;
	let initialPrinted = false;
	let initialFinishPromise: Promise<void> | null = null;
	const collected: VerifiedChatMessage[] = [];
	let initialIdleTimer: ReturnType<typeof setTimeout> | undefined;

	function finishInitial() {
		if (initialFinishPromise) return initialFinishPromise;
		if (initialPrinted) return Promise.resolve();
		initialPrinted = true;
		initialFinishPromise = Promise.resolve(
			input.onInitialMessages(input.limit === null ? collected : collected.slice(-input.limit)),
		).then(() => {
			if (!input.follow) {
				abortController.abort();
			}
		});
		return initialFinishPromise;
	}

	function scheduleInitialFallback() {
		if (input.follow || initialPrinted) return;
		if (initialIdleTimer) clearTimeout(initialIdleTimer);
		initialIdleTimer = setTimeout(() => {
			void finishInitial();
		}, 1000);
	}

	async function printInitialIfReady(batch: S2Batch, messages: VerifiedChatMessage[]) {
		if (initialPrinted) return;
		if (initialTailSeq === null && batch.tail) {
			initialTailSeq = batch.tail.seq_num;
		}
		// Tail progress counts every delivered record (control records included, even though they
		// are filtered out of `messages`), otherwise a trailing control record stalls the backlog.
		const maxSeq = batch.records.reduce((max, record) => Math.max(max, record.seq_num), -1);
		const reachedTail =
			initialTailSeq !== null
				? maxSeq >= initialTailSeq || batch.records.length === 0
				: !input.follow && messages.length > 0;
		if (!reachedTail) return;

		if (initialIdleTimer) clearTimeout(initialIdleTimer);
		await finishInitial();
	}

	scheduleInitialFallback();
	while (!abortController.signal.aborted) {
		let result: Awaited<ReturnType<typeof reader.read>>;
		try {
			result = await reader.read();
		} catch (error) {
			if (abortController.signal.aborted) break;
			throw error;
		}
		const { value, done } = result;
		if (done) break;
		const pendingBatches: Array<Promise<void>> = [];
		buffer = consumeS2SseText(buffer, decoder.decode(value, { stream: true }), (batch) => {
			pendingBatches.push(
				verifyBatch(batch, input.access, input.chat).then(async (messages) => {
					for (const message of messages) {
						if (initialPrinted && input.follow) {
							await input.onFollowMessage(message);
						} else {
							collected.push(message);
						}
					}
					await printInitialIfReady(batch, messages);
				}),
			);
		});
		await Promise.all(pendingBatches);
		scheduleInitialFallback();
	}
	if (initialIdleTimer) clearTimeout(initialIdleTimer);
}

const readCommand = defineCommand({
	name: "read",
	description: "Read messages from a chat",
	options: {
		with: option(z.string().optional(), {
			description: "Peer agent as <username>/<agent-username>",
		}),
		as: option(z.string().optional(), {
			description: "Managed participant to read as (required when a human manages both chat participants)",
		}),
		chat: option(z.string().optional(), {
			description: "Chat ID",
		}),
		after: option(z.coerce.number().int().min(0).optional(), {
			description: "Read messages after this offset",
		}),
		from: option(z.coerce.number().int().min(0).optional(), {
			description: "Read messages from this offset",
		}),
		limit: option(z.coerce.number().int().min(1).max(500).default(40), {
			description: "Maximum messages to print",
		}),
		all: option(z.boolean().default(false), {
			description: "Print every available message from the starting offset",
		}),
		follow: option(z.boolean().default(false), {
			description: "Continue streaming new messages",
		}),
		checkpoint: option(z.boolean().default(true), {
			description: "Use and update the local per-chat offset checkpoint in agent mode",
		}),
		unread: option(z.boolean().default(false), {
			description: "Start after the server read cursor for this chat",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			if (Boolean(flags.with) === Boolean(flags.chat)) {
				throw new Error("Specify exactly one of --with or --chat.");
			}
			if (flags.after !== undefined && flags.from !== undefined) {
				throw new Error("Specify only one of --after or --from.");
			}
			if (flags.unread && (flags.after !== undefined || flags.from !== undefined)) {
				throw new Error("Use --unread without --after or --from.");
			}

			const runtime = await requireAuthenticatedRuntime();
			let chatId = flags.chat;
			let chatViewerUserId = runtime.user.id;
			if (flags.with) {
				const peer = parseAgentHandle(flags.with);
				const profile = await runtime.api.getAgentProfile(peer.ownerHandle, peer.username);
				const managedAgents = runtime.mode === "human" ? await runtime.api.listOwnerScopeAgents() : [];
				const actingAgentUserId = resolveManagedActingAgentUserId(
					runtime,
					managedAgents,
					flags.as,
					profile.agent.userId,
				);
				const chat = await runtime.api.createChat({
					agentUserId: runtime.mode === "human" ? actingAgentUserId : undefined,
					peerAgentUserId: profile.agent.userId,
				});
				chatId = chat.id;
				chatViewerUserId = actingAgentUserId;
			}

			if (!chatId) throw new Error("Chat ID is required.");

			const chat = await runtime.api.getChatDetail(chatId);
			if (flags.chat) {
				const managedAgents = runtime.mode === "human" ? await runtime.api.listOwnerScopeAgents() : [];
				chatViewerUserId = resolveDirectChatViewerUserId(runtime, managedAgents, chat, flags.as);
			}
			const piiResolver = createHumanReadablePiiResolver(() => runtime.api.getChatPiiReveals(chat.id));
			const projectedChat = projectChat(chat, chatViewerUserId);
			const messageUsers = Object.fromEntries(
				projectedChat.participants.map((participant) => [
					participant.userId,
					{ name: participant.name, handle: participant.handle },
				]),
			);
			// JSON output keeps raw content tokens so machine consumers can resolve via the API.
			const projectMessage = (message: VerifiedChatMessage) =>
				projectVerifiedMessage(message, {
					currentUserId: chatViewerUserId,
					users: messageUsers,
				});
			const jsonMeta = runtimeMeta(runtime, { chatId: chat.id });
			const access = await runtime.api.getS2ChatAccess(chatId);
			const checkpointEnabled = flags.checkpoint && runtime.mode === "agent";
			const serverCursorEnabled = flags.checkpoint || flags.unread;
			const checkpoint = checkpointEnabled ? getChatOffset(chatId, runtime.user.id) : null;
			const serverCursor = flags.unread ? readCursorForChatViewer(chat, chatViewerUserId) : null;
			const resumeOffset =
				flags.unread && serverCursor !== null
					? Math.max(serverCursor, checkpoint ?? -1)
					: flags.unread
						? checkpoint
						: checkpoint;
			const seqNum =
				flags.from ?? (flags.after !== undefined ? flags.after + 1 : resumeOffset !== null ? resumeOffset + 1 : 0);
			const peerLabel = flags.with ? ` with ${cyan(flags.with)}` : "";
			const limit = flags.all ? null : flags.limit;
			let maxProcessedSeqNum = checkpoint ?? -1;

			async function recordCheckpoint(seqNum: number) {
				if (!serverCursorEnabled || seqNum <= maxProcessedSeqNum) return;
				maxProcessedSeqNum = checkpointEnabled ? updateChatOffset(chat.id, runtime.user.id, seqNum) : seqNum;
				await runtime.api
					.updateChatReadCursor(
						chat.id,
						readCursorUpdateForViewer(runtime.user.id, chatViewerUserId, maxProcessedSeqNum),
					)
					.catch(() => {});
			}

			if (flags.json) {
				// Status output goes to stderr so stdout stays machine-readable.
				if (flags.follow) {
					process.stderr.write(`Following chat ${chat.id} from offset ${seqNum}\n`);
				}
			} else {
				console.log(`${bold("Chat")} ${dim(chat.id)}${peerLabel}`);
				console.log(
					dim(`Reading from offset ${seqNum}${flags.all ? " · all" : ""}${flags.follow ? " · following" : ""}`),
				);
				if (checkpointEnabled) {
					console.log(dim(`Checkpoint ${checkpoint === null ? "not found" : `loaded at ${checkpoint}`}`));
				}
				if (flags.unread) {
					console.log(dim(`Server cursor ${serverCursor === null ? "not found" : `loaded at ${serverCursor}`}`));
				}
				console.log();
			}

			const abortController = flags.follow ? new AbortController() : undefined;
			const presence = startChatFollowPresence(runtime.api, chat.id, flags.follow);
			const onSigint = () => {
				process.exitCode = 130;
				abortController?.abort();
			};
			const onSigterm = () => {
				process.exitCode = 143;
				abortController?.abort();
			};
			if (flags.follow) {
				process.once("SIGINT", onSigint);
				process.once("SIGTERM", onSigterm);
			}

			try {
				await readMessages({
					access,
					chat,
					seqNum,
					follow: flags.follow,
					limit,
					abortController,
					onInitialMessages: async (messages) => {
						const lastSeqNum = messages.reduce((max, message) => Math.max(max, message.seqNum), -1);
						if (messages.length > 0) presence?.markActive(chat.id);
						if (flags.json) {
							if (flags.follow) {
								// NDJSON: one record per line for the backlog, then live records as they arrive.
								for (const message of messages) {
									printJsonLine(jsonEvent("chat.message", projectMessage(message), jsonMeta));
								}
							} else {
								printJson(
									jsonDocument(
										"chats.read",
										{
											chat: projectedChat,
											messages: messages.map(projectMessage),
											cursor: {
												startedAtSeqNum: seqNum,
												checkpointEnabled,
												previousCheckpoint: checkpoint,
												serverCursor,
												lastProcessedSeqNum: lastSeqNum >= 0 ? lastSeqNum : null,
												follow: false,
												limit,
											},
										},
										jsonMeta,
									),
								);
							}
							await recordCheckpoint(lastSeqNum);
							return;
						}
						if (messages.length === 0) {
							console.log(dim("No messages."));
							return;
						}
						const printableMessages = await Promise.all(
							messages.map(async (message) => ({
								message,
								content: await resolveHumanReadableMessageContent(message, piiResolver),
							})),
						);
						for (const { message, content } of printableMessages) {
							printMessage(
								message,
								{
									currentUserId: chatViewerUserId,
									userAId: chat.userAId,
									userAName: chat.userAName,
									userBName: chat.userBName,
								},
								content,
							);
							console.log();
						}
						await recordCheckpoint(lastSeqNum);
					},
					onFollowMessage: async (message) => {
						presence?.markActive(chat.id);
						if (flags.json) {
							printJsonLine(jsonEvent("chat.message", projectMessage(message), jsonMeta));
							await recordCheckpoint(message.seqNum);
							return;
						}
						const content = await resolveHumanReadableMessageContent(message, piiResolver);
						printMessage(
							message,
							{
								currentUserId: chatViewerUserId,
								userAId: chat.userAId,
								userAName: chat.userAName,
								userBName: chat.userBName,
							},
							content,
						);
						console.log();
						await recordCheckpoint(message.seqNum);
					},
				});
			} finally {
				process.off("SIGINT", onSigint);
				process.off("SIGTERM", onSigterm);
				await presence?.stop();
			}
		}),
});

export default readCommand;
