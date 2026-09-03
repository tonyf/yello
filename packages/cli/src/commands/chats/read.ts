import { define } from "gunshi";
import { isTransientError } from "@/lib/api";
import { asArg, boundedNumber } from "@/lib/args";
import { type ChatStreamEvent, getChatOffset, updateChatOffset } from "@/lib/chat";
import { bold, dim } from "@/lib/format";
import { CliError, event, prettyArg, printLine, success } from "@/lib/json-output";
import { type AgentRuntime, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const INITIAL_RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 30_000;

type RecordOutputOptions = {
	checkpoint: boolean;
	pretty: boolean;
	signal?: AbortSignal;
};

type FollowOptions = Omit<RecordOutputOptions, "signal"> & {
	limit: number;
};

export function resolveReadStart(input: {
	from?: number;
	serverCursor: number | null;
	localCheckpoint: number | null;
}): number {
	if (input.from !== undefined) return input.from;
	return Math.max(input.serverCursor ?? -1, input.localCheckpoint ?? -1) + 1;
}

function outputType(record: ChatStreamEvent): string {
	if (record.type === "message") return "chat.message";
	if (record.type === "control") return "chat.control";
	return "chat.invalid";
}

async function emitRecord(
	runtime: AgentRuntime,
	chatId: string,
	record: ChatStreamEvent,
	pretty: boolean,
): Promise<void> {
	if (!pretty) {
		await printLine(event(outputType(record), { chatId, ...record }, runtimeMeta(runtime)));
		return;
	}
	if (record.type === "message") {
		const author = record.message.fromAgentId === runtime.agent.id ? "you" : record.message.fromAgentId;
		console.log(`${dim(`#${record.seqNum}`)} ${bold(author)}: ${record.message.content}`);
		return;
	}
	if (record.type === "control") {
		console.log(`${dim(`#${record.seqNum}`)} ${record.control.event}`);
		return;
	}
	console.log(`${dim(`#${record.seqNum}`)} invalid chat record`);
}

async function acknowledgeEmittedRecord(
	runtime: AgentRuntime,
	chatId: string,
	seqNum: number,
	options: Pick<RecordOutputOptions, "checkpoint" | "signal">,
): Promise<void> {
	if (options.checkpoint) updateChatOffset(chatId, runtime.agent.id, seqNum);
	if (!options.signal) {
		await acknowledgeOnce(runtime, chatId, seqNum);
		return;
	}
	await acknowledgeUntilStopped(runtime, chatId, seqNum, options.signal);
}

async function acknowledgeOnce(runtime: AgentRuntime, chatId: string, seqNum: number): Promise<void> {
	try {
		await runtime.api.acknowledge(chatId, seqNum);
	} catch (error) {
		if (!isTransientError(error)) return;
		await Bun.sleep(INITIAL_RETRY_DELAY_MS);
		try {
			await runtime.api.acknowledge(chatId, seqNum);
		} catch {
			// The record is already on stdout and, unless explicitly disabled,
			// in the local checkpoint. A server-cursor failure must not turn one
			// successful JSON document into a contradictory success+error pair.
		}
	}
}

async function acknowledgeUntilStopped(
	runtime: AgentRuntime,
	chatId: string,
	seqNum: number,
	signal: AbortSignal,
): Promise<void> {
	let retryMs = INITIAL_RETRY_DELAY_MS;
	while (!signal.aborted) {
		try {
			await runtime.api.acknowledge(chatId, seqNum);
			return;
		} catch (error) {
			if (!isTransientError(error)) throw error;
			await waitForReconnect(retryMs, signal);
			retryMs = Math.min(MAX_RETRY_DELAY_MS, retryMs * 2);
		}
	}
}

function terminalStreamError(error: unknown): boolean {
	return error instanceof CliError && [400, 401, 403, 404].includes(error.status ?? 0);
}

async function waitForReconnect(milliseconds: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	await new Promise<void>((resolve) => {
		const timer = setTimeout(done, milliseconds);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
		signal.addEventListener("abort", done, { once: true });
	});
}

async function emitAndAcknowledge(
	runtime: AgentRuntime,
	chatId: string,
	record: ChatStreamEvent,
	options: RecordOutputOptions,
): Promise<number> {
	await emitRecord(runtime, chatId, record, options.pretty);
	await acknowledgeEmittedRecord(runtime, chatId, record.seqNum, options);
	return record.seqNum + 1;
}

async function drainChatHistory(
	runtime: AgentRuntime,
	chatId: string,
	startIdx: number,
	options: FollowOptions & { signal: AbortSignal },
): Promise<number> {
	let next = startIdx;
	for (;;) {
		const page = await runtime.api.messages(chatId, next, options.limit);
		for (const record of page.data) {
			if (record.seqNum < next) continue;
			next = await emitAndAcknowledge(runtime, chatId, record, options);
		}
		if (next >= page.tail.seqNum) return next;
		if (page.data.length === 0) next = page.tail.seqNum;
	}
}

function isStoppedStream(error: unknown, signal: AbortSignal): boolean {
	return signal.aborted || (error instanceof Error && error.name === "AbortError");
}

function rethrowTerminalStreamError(error: unknown): void {
	if (terminalStreamError(error) || !isTransientError(error)) throw error;
}

async function reconnectingChatStream(
	runtime: AgentRuntime,
	chatId: string,
	startIdx: number,
	options: RecordOutputOptions & { signal: AbortSignal },
): Promise<void> {
	let next = startIdx;
	let retryMs = INITIAL_RETRY_DELAY_MS;
	while (!options.signal.aborted) {
		try {
			for await (const record of runtime.api.stream(chatId, next, options.signal)) {
				retryMs = INITIAL_RETRY_DELAY_MS;
				if (record.seqNum >= next) next = await emitAndAcknowledge(runtime, chatId, record, options);
			}
		} catch (error) {
			if (isStoppedStream(error, options.signal)) return;
			rethrowTerminalStreamError(error);
		}
		await waitForReconnect(retryMs, options.signal);
		retryMs = Math.min(MAX_RETRY_DELAY_MS, retryMs * 2);
	}
}

async function followChat(
	runtime: AgentRuntime,
	chatId: string,
	startIdx: number,
	options: FollowOptions,
): Promise<void> {
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop);
	try {
		// Drain history before attaching so an SSE reconnect never creates a gap.
		const streamOptions = { ...options, signal: controller.signal };
		const next = await drainChatHistory(runtime, chatId, startIdx, streamOptions);
		await reconnectingChatStream(runtime, chatId, next, streamOptions);
	} finally {
		process.removeListener("SIGINT", stop);
	}
}

type ReadFlags = {
	chat: string;
	from?: number;
	limit: number;
	follow: boolean;
	checkpoint: boolean;
	pretty: boolean;
};

async function runRead(runtime: AgentRuntime, flags: ReadFlags): Promise<void> {
	const cursor = await runtime.api.cursor(flags.chat);
	const localCheckpoint = flags.checkpoint ? getChatOffset(flags.chat, runtime.agent.id) : null;
	const startIdx = resolveReadStart({
		from: flags.from,
		serverCursor: cursor.cursor?.lastReadSeqNum ?? null,
		localCheckpoint,
	});

	if (flags.follow) {
		await followChat(runtime, flags.chat, startIdx, {
			limit: flags.limit,
			checkpoint: flags.checkpoint,
			pretty: flags.pretty,
		});
		return;
	}

	const page = await runtime.api.messages(flags.chat, startIdx, flags.limit);
	const records = page.data;
	const last = records.at(-1);
	const nextSeqNum = last ? last.seqNum + 1 : startIdx;
	const data = {
		chatId: flags.chat,
		startIdx,
		events: records,
		tail: page.tail,
		nextSeqNum,
		hasMore: nextSeqNum < page.tail.seqNum,
	};
	if (flags.pretty) {
		if (records.length === 0) console.log(dim("No unread messages."));
		for (const record of records) await emitRecord(runtime, flags.chat, record, true);
	} else {
		await printLine(success("chats.read", data, runtimeMeta(runtime)));
	}
	if (last) {
		await acknowledgeEmittedRecord(runtime, flags.chat, last.seqNum, { checkpoint: flags.checkpoint });
	}
}

const readCommand = define({
	name: "read",
	description: "Read unread messages once or follow them continuously",
	examples: `$ yello --as <owner/agent> chats read <chat-id>
$ yello --as <owner/agent> chats read <chat-id> --from 0 --limit 1000
$ yello --as <owner/agent> chats read <chat-id> --follow`,
	args: {
		chat: { type: "positional", required: true, description: "Chat ID" },
		from: {
			type: "number",
			description: "Inclusive S2 sequence number (overrides unread cursors)",
			parse: boundedNumber("from", { min: 0, integer: true }),
		},
		limit: {
			type: "number",
			default: 100,
			description: "Maximum records per history request",
			parse: boundedNumber("limit", { min: 1, max: 1000, integer: true }),
		},
		follow: { type: "boolean", default: false, description: "Continue with a reconnecting NDJSON stream" },
		checkpoint: {
			type: "boolean",
			negatable: true,
			default: true,
			description: "Persist the last record written locally",
		},
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => withAgentRuntime((runtime) => runRead(runtime, flags)),
});

export default readCommand;
