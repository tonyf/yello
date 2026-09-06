import { S2Error } from "@s2-dev/streamstore";
import { compareSeqNum, nextSeqNum, type SeqNum } from "@server/protocol/streams";
import { STREAM_PAGE_RECORDS, type StoredRecord, type StreamBackend, type StreamReceipt } from "./backend";
import { AppendPositionMismatch, expiredCursor, StreamError } from "./errors";
import { streamMetric } from "./metrics";

/** Reducers run synchronously and validate before modifying state. All state advances through replay. */
export class StreamReplica<State> {
	private pending: Promise<void> = Promise.resolve();
	private position: SeqNum;
	private view: State;
	constructor(
		readonly backend: StreamBackend,
		initial: State,
		private readonly reduce: (state: State, record: StoredRecord) => State,
		from: SeqNum = "0",
		private readonly verify?: (record: StoredRecord) => Promise<void>,
	) {
		this.view = initial;
		this.position = from;
	}
	get nextSeqNum() {
		return this.position;
	}
	/** Inspect synchronously so the returned position and selected values describe the same state. */
	inspect<T>(select: (state: Readonly<State>, next: SeqNum) => T): T {
		return select(this.view, this.position);
	}
	catchUp(target: SeqNum, signal?: AbortSignal): Promise<void> {
		const task = this.pending.then(async () => {
			const started = performance.now(),
				from = this.position;
			streamMetric("replica.lag_records", (BigInt(target) - BigInt(this.position)).toString());
			while (compareSeqNum(this.position, target) < 0) {
				signal?.throwIfAborted();
				const remaining = BigInt(target) - BigInt(this.position);
				const rows = await this.backend.read(
					this.position,
					Number(remaining < BigInt(STREAM_PAGE_RECORDS) ? remaining : BigInt(STREAM_PAGE_RECORDS)),
					signal,
				);
				if (!rows.length) expiredCursor();
				for (const row of rows) {
					if (compareSeqNum(row.seqNum, target) >= 0) break;
					if (row.seqNum !== this.position) expiredCursor(row.seqNum);
					if (!row.command) {
						await this.verify?.(row);
						this.view = this.reduce(this.view, row);
					}
					this.position = nextSeqNum(row.seqNum);
				}
			}
			streamMetric("replica.applied_records", (BigInt(this.position) - BigInt(from)).toString());
			streamMetric("replica.catchup_ms", performance.now() - started);
		});
		this.pending = task.catch(() => {});
		return task;
	}
	async fresh(signal?: AbortSignal) {
		await this.catchUp(await this.backend.tail(signal), signal);
		return this.position;
	}
}

export type OperationResult = StreamReceipt & {
	key: string;
	requestDigest: string;
	digestKeyId: string;
	eventId: string;
};

/** Complete-prefix lookup + CAS handles concurrent writers and an acknowledgment lost after commit. */
export async function appendOperation<State>(input: {
	replica: StreamReplica<State>;
	lookup: (state: Readonly<State>) => OperationResult | undefined;
	matches: (result: OperationResult) => boolean;
	prepare: (state: Readonly<State>) => Promise<string>;
	signal?: AbortSignal;
	maxAttempts?: number;
}): Promise<OperationResult> {
	const { replica, signal } = input;
	const started = performance.now();
	let prepared: { body: string; expected: SeqNum } | undefined;
	for (let attempt = 0; attempt < (input.maxAttempts ?? 12); attempt++) {
		signal?.throwIfAborted();
		await replica.fresh(signal);
		const existing = replica.inspect(input.lookup);
		if (existing) {
			if (!input.matches(existing))
				throw new StreamError("operation_conflict", "This operation key was already used for a different request.");
			streamMetric("append.duration_ms", performance.now() - started);
			return existing;
		}
		// Once replay passes an unresolved attempt's position, its conditional append cannot land there.
		if (prepared && compareSeqNum(replica.nextSeqNum, prepared.expected) > 0) prepared = undefined;
		if (!prepared) {
			const expected = replica.nextSeqNum;
			const body = await replica.inspect(input.prepare);
			prepared = { body, expected };
		}
		try {
			const ack = await replica.backend.append(prepared.body, prepared.expected, signal);
			await replica.catchUp(ack.nextSeqNum, signal);
			const committed = replica.inspect(input.lookup);
			if (!committed || !input.matches(committed))
				throw new StreamError("stream_format_error", "Committed operation is missing from replay.", 503);
			streamMetric("append.duration_ms", performance.now() - started);
			return committed;
		} catch (error) {
			if (error instanceof StreamError || (error instanceof S2Error && error.status < 500 && error.status !== 429))
				throw error;
			if (error instanceof AppendPositionMismatch) {
				streamMetric("append.cas_conflict", 1);
				prepared = undefined;
				continue;
			}
			signal?.throwIfAborted();
			streamMetric("append.ambiguous_failure", 1);
			// Preserve bytes and expected position for an ambiguous retry. Replay always happens first.
			if (attempt + 1 >= (input.maxAttempts ?? 12)) throw error;
			await new Promise<void>((resolve) => setTimeout(resolve, Math.min(50 * 2 ** attempt, 1000)));
		}
	}
	throw new StreamError("stream_unavailable", "The conversation is busy. Retry with the same operation key.", 503);
}
