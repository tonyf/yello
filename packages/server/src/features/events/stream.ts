import type { StoredRecord } from "@server/features/streams/backend";
import { expiredCursor, StreamError } from "@server/features/streams/errors";
import { streamMetric } from "@server/features/streams/metrics";
import { verifyRecord } from "@server/features/streams/records";
import type { AgentEventPage } from "@server/protocol/events";
import { nextSeqNum, type SeqNum, type SourceDescriptor } from "@server/protocol/streams";
import { HTTPException } from "hono/http-exception";
import { type EventCaller, projectAgentEvent } from "./store";

const encoder = new TextEncoder();
let activeReaders = 0;
/** Pull-driven S2 follow with bounded batches, idle authorization checks, and no PostgreSQL wakeup loop. */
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
	async function take(wait: number): Promise<IteratorResult<StoredRecord> | null> {
		pending ??= iterator.next();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const result = await Promise.race([
				pending,
				new Promise<null>((resolve) => {
					timer = setTimeout(() => resolve(null), wait);
				}),
			]);
			if (result !== null) pending = undefined;
			return result;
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
					const rows: StoredRecord[] = [];
					let limited = false;
					let bytes = 0,
						deadline = 0;
					while (rows.length < 100 && bytes < 1024 * 1024) {
						const next = await take(
							rows.length ? Math.max(0, deadline - Date.now()) : (input.revalidateMs ?? 15_000),
						);
						if (!next) break;
						if (next.done) {
							if (!signal.aborted) throw new Error("S2 follow ended");
							break;
						}
						if (!rows.length) deadline = Date.now() + (input.batchMs ?? 10);
						rows.push(next.value);
						bytes += Buffer.byteLength(next.value.body);
						if (Date.now() >= deadline) {
							limited = true;
							break;
						}
					}
					if (stopped || signal.aborted) {
						stop();
						controller.close();
						return;
					}
					for (const row of rows) await verifyRecord(input.source, row);
					const caller = await input.authorize();
					let next = cursor;
					for (const row of rows) {
						if (row.seqNum !== next) expiredCursor(row.seqNum);
						next = nextSeqNum(row.seqNum);
					}
					const page: AgentEventPage = {
						version: 2,
						source: input.source,
						fromSeqNum: cursor,
						nextSeqNum: next,
						events: rows.flatMap((row) => projectAgentEvent(caller, input.source, row)),
						hasMore: limited || rows.length === 100 || bytes >= 1024 * 1024,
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
