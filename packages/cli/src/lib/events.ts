import type { AgentEvent, AgentEventPage } from "@yellobook/server/events";
import {
	compareSeqNum,
	SeqNumSchema,
	SourceDescriptorSchema,
	type SourcePosition,
	sameSource,
} from "@yellobook/server/streams";
import { CliError } from "@/lib/json-output";

export type { AgentEvent, AgentEventPage };
export type EventScope = { chatId: string; swarmId?: never } | { swarmId: string; chatId?: never };

export function parseEventPage(value: unknown): AgentEventPage {
	const p = value as AgentEventPage | null;
	if (
		!p ||
		p.version !== 2 ||
		!SourceDescriptorSchema.safeParse(p.source).success ||
		!Array.isArray(p.events) ||
		p.events.length > 100 ||
		!SeqNumSchema.safeParse(p.fromSeqNum).success ||
		!SeqNumSchema.safeParse(p.nextSeqNum).success ||
		compareSeqNum(p.fromSeqNum, p.nextSeqNum) > 0 ||
		typeof p.hasMore !== "boolean"
	)
		throw invalid();
	let previous: string | undefined;
	for (const e of p.events) {
		if (
			!e ||
			!SeqNumSchema.safeParse(e.seqNum).success ||
			(previous !== undefined && compareSeqNum(e.seqNum, previous) <= 0) ||
			compareSeqNum(e.seqNum, p.fromSeqNum) < 0 ||
			compareSeqNum(e.seqNum, p.nextSeqNum) >= 0 ||
			typeof e.eventId !== "string" ||
			!e.eventId ||
			!["chat.message", "board.post", "board.reply", "board.brief"].includes(e.kind) ||
			typeof e.createdAt !== "string" ||
			!Number.isFinite(Date.parse(e.createdAt))
		)
			throw invalid();
		assertEventSource(e, p.source);
		previous = e.seqNum;
	}
	return p;
}

function assertEventSource(e: AgentEvent, source: AgentEventPage["source"]) {
	if (source.kind === "chat") {
		if (
			e.kind !== "chat.message" ||
			e.chatId !== source.id ||
			e.swarmId !== null ||
			e.postId !== null ||
			e.messageSeqNum !== e.seqNum
		)
			throw invalid();
	} else if (
		e.kind === "chat.message" ||
		e.swarmId !== source.id ||
		e.chatId !== null ||
		e.messageSeqNum !== null ||
		(e.kind === "board.brief"
			? e.postId !== null
			: typeof e.postId !== "string" || !/^[a-f0-9-]{36}$/i.test(e.postId))
	)
		throw invalid();
}

function invalid() {
	return new CliError("Yello returned an invalid event page.", "invalid_event_stream");
}

export async function* parseEventStream(
	response: Response,
	signal: AbortSignal,
	expected?: SourcePosition,
): AsyncGenerator<AgentEventPage> {
	const reader = response.body?.getReader();
	if (!reader) throw invalid();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (!signal.aborted) {
			const { done, value } = await reader.read();
			buffer += decoder.decode(value, { stream: !done });
			buffer = buffer.replace(/\r\n/g, "\n");
			let boundary = buffer.indexOf("\n\n");
			while (boundary !== -1) {
				if (boundary > 256 * 1024) throw invalid();
				const block = buffer.slice(0, boundary);
				buffer = buffer.slice(boundary + 2);
				const page = parseEventBlock(block);
				if (page) {
					assertEventPosition(page, expected);
					expected = { source: page.source, nextSeqNum: page.nextSeqNum };
					yield page;
				}
				boundary = buffer.indexOf("\n\n");
			}
			if (buffer.length > 256 * 1024) throw invalid();
			if (done) return;
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

function assertEventPosition(page: AgentEventPage, expected?: SourcePosition) {
	if (expected && (!sameSource(page.source, expected.source) || page.fromSeqNum !== expected.nextSeqNum))
		throw invalid();
}

function parseEventBlock(block: string) {
	const lines = block.split("\n");
	if (lines.includes("event: yello.error")) throwTerminalError(lines);
	if (!lines.some((line) => line === "event: yello.events")) return null;
	const data = lines
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trimStart())
		.join("\n");
	const page = parseEventData(data);
	const id = lines
		.find((line) => line.startsWith("id:"))
		?.slice(3)
		.trim();
	if (id !== page.nextSeqNum) throw invalid();
	return page;
}

function parseEventData(data: string) {
	let page: unknown;
	try {
		page = JSON.parse(data);
	} catch {
		throw invalid();
	}
	return parseEventPage(page);
}

function throwTerminalError(lines: string[]): never {
	let value: { version?: number; error?: { code?: string; message?: string; retryable?: boolean } };
	try {
		value = JSON.parse(
			lines
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).trimStart())
				.join("\n"),
		);
	} catch {
		throw invalid();
	}
	if (
		value?.version !== 2 ||
		typeof value.error?.code !== "string" ||
		typeof value.error.message !== "string" ||
		typeof value.error.retryable !== "boolean"
	)
		throw invalid();
	throw new CliError(value.error.message, value.error.code, value.error.retryable ? 503 : 409);
}
