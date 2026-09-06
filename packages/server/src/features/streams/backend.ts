import { AppendInput, AppendRecord, type S2Basin, S2Error, SeqNumMismatchError } from "@s2-dev/streamstore";
import {
	compareSeqNum,
	nextSeqNum,
	type SeqNum,
	type SourceDescriptor,
	sdkSeqNum,
	seqNum,
} from "@server/protocol/streams";
import { AppendPositionMismatch, expiredCursor, StreamError } from "./errors";

export const STREAM_PAGE_RECORDS = 100;
export const STREAM_PAGE_BYTES = 1024 * 1024;
export type StoredRecord = { seqNum: SeqNum; body: string; timestamp: string; command?: boolean };
export type StreamReceipt = { seqNum: SeqNum; nextSeqNum: SeqNum; timestamp: string };
export interface StreamBackend {
	tail(signal?: AbortSignal): Promise<SeqNum>;
	read(from: SeqNum, count: number, signal?: AbortSignal): Promise<StoredRecord[]>;
	append(body: string, expected: SeqNum, signal?: AbortSignal): Promise<StreamReceipt>;
	follow(from: SeqNum, signal: AbortSignal): AsyncIterable<StoredRecord>;
}

export function sourceStreamName(source: Pick<SourceDescriptor, "kind" | "id">) {
	return `${source.kind === "chat" ? "chats" : "swarms"}/${source.id}`;
}

/** Creation/configuration belongs to source provisioning, never the per-message write path. */
export async function provisionSourceStream(basin: S2Basin, source: Pick<SourceDescriptor, "kind" | "id">) {
	const stream = sourceStreamName(source);
	// S2 defines minAgeSecs: 0 as disabling deletion, including before the first append.
	try {
		await basin.streams.create({
			stream,
			config: { retentionPolicy: { infinite: {} }, deleteOnEmpty: { minAgeSecs: 0 } },
		});
	} catch (error) {
		if (!(error instanceof S2Error) || error.status !== 409) throw error;
		await basin.streams.reconfigure({ stream, retentionPolicy: { infinite: {} }, deleteOnEmpty: { minAgeSecs: 0 } });
	}
}

function normalize(record: {
	seqNum: number;
	body: string;
	timestamp: Date;
	headers: readonly (readonly [string, string])[];
}): StoredRecord {
	return {
		seqNum: seqNum(record.seqNum),
		body: record.body,
		timestamp: record.timestamp.toISOString(),
		command: record.headers.length === 1 && record.headers[0]?.[0] === "",
	};
}
function readError(error: unknown): never {
	if (error instanceof S2Error && error.status === 416) expiredCursor();
	if (error instanceof S2Error && error.status === 404)
		throw new StreamError(
			"stream_unavailable",
			"The conversation stream is missing. Restore its history before continuing.",
			503,
		);
	throw error;
}

export function s2Backend(basin: S2Basin, source: Pick<SourceDescriptor, "kind" | "id">): StreamBackend {
	const stream = basin.stream(sourceStreamName(source));
	return {
		async tail(signal) {
			try {
				return seqNum((await stream.checkTail({ signal })).tail.seqNum);
			} catch (error) {
				return readError(error);
			}
		},
		async read(from, count, signal) {
			try {
				const result = await stream.read(
					{
						start: { from: { seqNum: sdkSeqNum(from) }, clamp: false },
						stop: {
							limits: { count: Math.min(Math.max(count, 1), STREAM_PAGE_RECORDS), bytes: STREAM_PAGE_BYTES },
							waitSecs: 0,
						},
						ignoreCommandRecords: false,
					},
					{ signal },
				);
				return result.records.map(normalize);
			} catch (error) {
				return readError(error);
			}
		},
		async append(body, expected, signal) {
			try {
				const ack = await stream.append(
					AppendInput.create([AppendRecord.string({ body, timestamp: Date.now() })], {
						matchSeqNum: sdkSeqNum(expected),
					}),
					{ signal },
				);
				const start = seqNum(ack.start.seqNum);
				const end = seqNum(ack.end.seqNum);
				if (start !== expected || end !== nextSeqNum(start))
					throw new StreamError("stream_format_error", "Unexpected append receipt", 503);
				return { seqNum: start, nextSeqNum: end, timestamp: ack.start.timestamp.toISOString() };
			} catch (error) {
				if (error instanceof SeqNumMismatchError) throw new AppendPositionMismatch();
				throw error;
			}
		},
		async *follow(from, signal) {
			try {
				const session = await stream.readSession(
					{ start: { from: { seqNum: sdkSeqNum(from) }, clamp: false }, ignoreCommandRecords: false },
					{ signal },
				);
				let expected = from;
				for await (const row of session) {
					const record = normalize(row);
					if (record.seqNum !== expected) expiredCursor(record.seqNum);
					expected = nextSeqNum(record.seqNum);
					yield record;
				}
				if (!signal.aborted)
					throw new StreamError(
						"stream_unavailable",
						"S2 follow ended; reconnect from the committed checkpoint.",
						503,
					);
			} catch (error) {
				if (!signal.aborted) readError(error);
			}
		},
	};
}

export async function assertReadablePosition(backend: StreamBackend, from: SeqNum, signal?: AbortSignal) {
	const tail = await backend.tail(signal);
	if (compareSeqNum(from, tail) > 0)
		throw new StreamError("invalid_stream_cursor", "Checkpoint is beyond the conversation tail.", 400);
	if (from !== tail) {
		const first = (await backend.read(from, 1, signal))[0];
		if (!first || first.seqNum !== from) expiredCursor(first?.seqNum);
	}
	return tail;
}
