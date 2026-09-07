import type { StoredRecord } from "@server/features/streams/backend";
import { expiredCursor, StreamError } from "@server/features/streams/errors";
import { streamMetric } from "@server/features/streams/metrics";
import { verifyRecord } from "@server/features/streams/records";
import { type AgentEventPage, EVENT_PAGE_RECORDS } from "@server/protocol/events";
import { nextSeqNum, type SeqNum, type SourceDescriptor } from "@server/protocol/streams";
import { HTTPException } from "hono/http-exception";
import { type EventCaller, projectAgentEvent } from "./store";

const encoder = new TextEncoder();
let activeReaders = 0;
/** Pull-driven event delivery with bounded batches and idle authorization checks. */
export function createAgentEventStream(input: {
	after: SeqNum;
	source: SourceDescriptor;
	signal: AbortSignal;
	follow: (from: SeqNum, signal: AbortSignal) => AsyncIterable<StoredRecord>;
	authorize: () => Promise<EventCaller>;
	revalidateMs?: number;
	batchMs?: number;
}) {
	let cursor = input.after;
	const abort = new AbortController(),
		signal = AbortSignal.any([abort.signal, input.signal]);
	const iterator = input.follow(cursor, signal)[Symbol.asyncIterator]();
	let pending: Promise<IteratorResult<StoredRecord>> | undefined;
	let stopped = false;
	streamMetric("gateway.active_readers", ++activeReaders);
	function stop() {
		if (!stopped) streamMetric("gateway.active_readers", --activeReaders);
		stopped = true;
		abort.abort();
		void pending?.catch(() => {});
		void iterator.return?.().catch(() => {});
	}
	async function take(wait: number): Promise<StoredRecord | null> {
		pending ??= iterator.next();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const result = await Promise.race([
				pending,
				new Promise<null>((resolve) => {
					timer = setTimeout(() => resolve(null), wait);
				}),
			]);
			if (result === null) return null;
			pending = undefined;
			if (!result.done) return result.value;
			if (!signal.aborted) throw new Error("Event follow ended");
			return null;
		} finally {
			clearTimeout(timer);
		}
	}
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					if (stopped || signal.aborted) {
						stop();
						controller.close();
						return;
					}
					await input.authorize();
					const { rows, bytes, hasMore } = await readBatch(
						take,
						input.revalidateMs ?? 15_000,
						input.batchMs ?? 10,
					);
					if (stopped || signal.aborted) {
						stop();
						controller.close();
						return;
					}
					for (const row of rows) await verifyRecord(input.source, row);
					const caller = await input.authorize();
					const next = scannedPosition(cursor, rows);
					const page: AgentEventPage = {
						version: 2,
						source: input.source,
						fromSeqNum: cursor,
						nextSeqNum: next,
						events: rows.flatMap((row) => projectAgentEvent(caller, input.source, row)),
						hasMore,
					};
					streamMetric("gateway.scanned_bytes", bytes);
					streamMetric("gateway.scanned_records", rows.length);
					streamMetric("gateway.emitted_events", page.events.length);
					streamMetric("gateway.queue_records", rows.length);
					cursor = next;
					controller.enqueue(
						encoder.encode(`id: ${cursor}\nevent: yello.events\ndata: ${JSON.stringify(page)}\n\n`),
					);
				} catch (cause) {
					stop();
					controller.enqueue(
						encoder.encode(`event: yello.error\ndata: ${JSON.stringify(terminalError(cause))}\n\n`),
					);
					controller.close();
				}
			},
			cancel: stop,
		},
		{ highWaterMark: 0 },
	);
}

async function readBatch(take: (wait: number) => Promise<StoredRecord | null>, idleMs: number, batchMs: number) {
	const rows: StoredRecord[] = [];
	let limited = false;
	let bytes = 0,
		deadline = 0;
	while (rows.length < EVENT_PAGE_RECORDS && bytes < 1024 * 1024) {
		const next = await take(rows.length ? Math.max(0, deadline - Date.now()) : idleMs);
		if (!next) break;
		if (!rows.length) deadline = Date.now() + batchMs;
		rows.push(next);
		bytes += Buffer.byteLength(next.body);
		if (Date.now() >= deadline) {
			limited = true;
			break;
		}
	}
	return { rows, bytes, hasMore: limited || rows.length === EVENT_PAGE_RECORDS || bytes >= 1024 * 1024 };
}

/** A filtered batch still accounts for every contiguous source record. */
function scannedPosition(from: SeqNum, rows: StoredRecord[]): SeqNum {
	let next = from;
	for (const row of rows) {
		if (row.seqNum !== next) expiredCursor(row.seqNum);
		next = nextSeqNum(row.seqNum);
	}
	return next;
}

function terminalError(cause: unknown) {
	const status = cause instanceof HTTPException ? cause.status : 503;
	const code =
		cause instanceof StreamError
			? cause.code
			: status === 401
				? "event_auth_expired"
				: status < 500
					? "event_access_denied"
					: "stream_unavailable";
	const permanent = [
		"cursor_expired",
		"invalid_stream_cursor",
		"source_generation_mismatch",
		"stream_format_error",
		"stream_migration_required",
	].includes(code);
	return {
		version: 2,
		error: {
			code,
			status,
			retryable: !permanent && (status === 401 || status >= 500),
			message:
				cause instanceof StreamError ? cause.message : "Event stream closed; revalidate access before continuing.",
		},
	};
}
