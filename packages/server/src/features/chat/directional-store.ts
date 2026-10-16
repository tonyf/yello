import { AppendInput, AppendRecord, type ReadRecord, type S2Basin, S2Error } from "@s2-dev/streamstore";
import { logger, serializeError } from "@server/infra/logger";
import {
	type ConversationCursor,
	type Direction,
	type DirectionalLayout,
	DirectionalRecord,
	decodeConversationCursor,
	encodeConversationCursor,
	type PositionedRecord,
	positionNumber,
	type Receipt,
} from "@server/protocol/directional";
import { type DirectionalActivityIndex, directionalActivityIndex } from "./directional-activity";
import type { ChatRetentionPolicy } from "./retention-policy";

export class DirectionalError extends Error {
	constructor(
		public code: string,
		public status: 400 | 403 | 409 | 503 = 409,
	) {
		super(code);
	}
}

export function asDirectionalError(cause: unknown): DirectionalError | undefined {
	if (cause instanceof DirectionalError) return cause;

	if (cause instanceof S2Error && cause.status === 404) return new DirectionalError("history_unavailable");
}

export function decodeRecord(chatId: string, direction: Direction, raw: ReadRecord): PositionedRecord {
	positionNumber(String(raw.seqNum));
	let record: DirectionalRecord | null;

	if (raw.headers.some(([key, value]) => key === "" && value === "fence")) record = null;
	else {
		try {
			record = DirectionalRecord.parse(JSON.parse(raw.body));
		} catch {
			throw new DirectionalError("malformed_record");
		}

		if (record.chatId !== chatId || record.authorAgentId !== direction.agentId)
			throw new DirectionalError("source_mismatch");

		if (
			record.type === "chat.message" &&
			(record.message.chatId !== chatId || record.message.fromAgentId !== direction.agentId)
		)
			throw new DirectionalError("source_mismatch");
	}

	return {
		direction: { agentId: direction.agentId, streamId: direction.streamId, generation: direction.generation },
		position: String(raw.seqNum),
		timestamp: raw.timestamp.toISOString(),
		record,
	};
}

export class DirectionalStore {
	constructor(
		readonly basin: S2Basin,
		readonly chatId: string,
		readonly layout: DirectionalLayout,
		private readonly activityIndex: DirectionalActivityIndex = directionalActivityIndex,
	) {}
	direction(agentId: string) {
		const d = this.layout.directions.find((d) => d.agentId === agentId);

		if (!d) throw new DirectionalError("invalid_sender", 403);

		return d;
	}
	peer(agentId: string) {
		const direction = this.direction(agentId);
		const peer = this.layout.directions.find((d) => d.agentId !== direction.agentId);

		if (!peer) throw new DirectionalError("invalid_sender", 403);

		return peer;
	}
	async tail(d: Direction, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const { tail } = await this.basin.stream(d.streamId).checkTail({ signal });
		signal?.throwIfAborted();
		positionNumber(String(tail.seqNum));

		return String(tail.seqNum);
	}
	async *scan(d: Direction, start: string, tail: string, signal?: AbortSignal): AsyncGenerator<PositionedRecord> {
		let position = positionNumber(start);
		const end = positionNumber(tail);

		if (position > end) throw new DirectionalError("cursor_beyond_tail");

		while (position < end) {
			signal?.throwIfAborted();

			const batch = await this.basin.stream(d.streamId).read(
				{
					start: { from: { seqNum: position }, clamp: false },
					stop: { limits: { count: Math.min(100, end - position) } },
				},
				{ signal },
			);

			signal?.throwIfAborted();

			if (!batch.records.length) throw new DirectionalError("history_unavailable");

			for (const raw of batch.records) {
				if (raw.seqNum !== position) throw new DirectionalError("history_gap");
				yield decodeRecord(this.chatId, d, raw);
				position++;
			}
		}
	}
	async inspect(agentId: string, rejectOperationId?: string) {
		const own = this.direction(agentId),
			peer = this.peer(agentId);

		// A receipt in the fixed own snapshot can only refer to peer records that already exist.
		const tail = await this.tail(own);
		const peerTail = await this.tail(peer);
		let receipt: Receipt | null = null;
		let latestMessagePosition = "0";
		const recent: PositionedRecord[] = [];

		for await (const entry of this.scan(own, "0", tail)) {
			if (rejectOperationId && entry.record?.operationId === rejectOperationId)
				throw new DirectionalError("operation_already_exists");
			recent.push(entry);

			if (entry.record?.type === "chat.message") latestMessagePosition = String(BigInt(entry.position) + 1n);

			if (recent.length > 50) recent.shift();

			if (entry.record?.type !== "chat.receipt") continue;
			this.validateReceipt(agentId, entry.record, peerTail);

			if (receipt && BigInt(entry.record.nextPosition) < BigInt(receipt.nextPosition))
				throw new DirectionalError("receipt_regression");
			receipt = entry.record;
		}

		return { own, peer, tail, peerTail, receipt, recent, latestMessagePosition };
	}
	async activity(agentId: string, signal?: AbortSignal) {
		const own = this.direction(agentId);
		// Capture our stream before validating any new receipt against its peer.
		const tail = await this.tail(own, signal);
		const key = this.activityKey(agentId);
		const cached = await this.activityIndex.get(key);
		signal?.throwIfAborted();

		// Unchanged streams need neither replay nor another index write.
		if (cached?.tail === tail) return cached;

		const checkpoint =
			cached && BigInt(cached.tail) <= BigInt(tail)
				? cached
				: { tail: "0", receipt: null, latestMessagePosition: "0" };

		let peerTail: string | undefined;

		for await (const entry of this.scan(own, checkpoint.tail, tail, signal)) {
			if (entry.record?.type === "chat.message")
				checkpoint.latestMessagePosition = String(BigInt(entry.position) + 1n);

			if (entry.record?.type !== "chat.receipt") continue;
			peerTail ??= await this.tail(this.peer(agentId), signal);
			this.validateReceipt(agentId, entry.record, peerTail);

			if (checkpoint.receipt && BigInt(entry.record.nextPosition) < BigInt(checkpoint.receipt.nextPosition))
				throw new DirectionalError("receipt_regression");
			checkpoint.receipt = entry.record;
		}

		signal?.throwIfAborted();
		checkpoint.tail = tail;
		await this.activityIndex.set(key, checkpoint);

		return checkpoint;
	}

	private activityKey(agentId: string) {
		return `yello:directional-activity:v1:${JSON.stringify([this.chatId, this.layout])}:${agentId}`;
	}

	validateReceipt(
		agentId: string,
		receipt: Pick<Receipt, "peerStreamId" | "peerGeneration" | "nextPosition">,
		tail: string,
	) {
		const peer = this.peer(agentId);

		if (receipt.peerStreamId !== peer.streamId || receipt.peerGeneration !== peer.generation)
			throw new DirectionalError("generation_mismatch");

		if (BigInt(receipt.nextPosition) > BigInt(tail)) throw new DirectionalError("receipt_beyond_tail");
	}
	async append(d: Direction, expectedPosition: string, fencingToken: string, records: DirectionalRecord[]) {
		if (!fencingToken) throw new DirectionalError("fence_required", 403);

		const ack = await this.basin.stream(d.streamId).append(
			AppendInput.create(
				records.map((record) => AppendRecord.string({ body: JSON.stringify(record), timestamp: Date.now() })),
				{ matchSeqNum: positionNumber(expectedPosition), fencingToken },
			),
		);

		if (
			ack.start.seqNum !== positionNumber(expectedPosition) ||
			ack.end.seqNum !== positionNumber(expectedPosition) + records.length
		)
			throw new DirectionalError("append_uncertain", 503);

		return { nextPosition: String(ack.end.seqNum), records };
	}
	async cursor(fromAgentId: string | null, encoded?: string, signal?: AbortSignal): Promise<ConversationCursor> {
		signal?.throwIfAborted();

		if (fromAgentId) this.direction(fromAgentId);

		if (encoded) {
			let cursor: ConversationCursor;

			try {
				cursor = decodeConversationCursor(encoded);
			} catch {
				throw new DirectionalError("invalid_cursor", 400);
			}

			if (
				cursor.chatId !== this.chatId ||
				cursor.fromAgentId !== fromAgentId ||
				cursor.directions.some(
					(d, i) =>
						d.streamId !== this.layout.directions[i]?.streamId ||
						d.generation !== this.layout.directions[i]?.generation ||
						d.agentId !== this.layout.directions[i]?.agentId,
				)
			)
				throw new DirectionalError("cursor_source_mismatch", 400);

			for (const d of cursor.directions) {
				positionNumber(d.position);
				positionNumber(d.tail);

				if (BigInt(d.position) > BigInt(d.tail)) throw new DirectionalError("invalid_cursor", 400);
			}

			return cursor;
		}

		return {
			v: 2,
			chatId: this.chatId,
			fromAgentId,
			directions: await Promise.all(
				this.layout.directions.map(async (d) => ({ ...d, position: "0", tail: await this.tail(d, signal) })),
			),
		};
	}
	private async recentMessages(d: ConversationCursor["directions"][number], limit: number, signal?: AbortSignal) {
		// A recent history page must not replay the whole stream to build the activity index.
		// Reuse an existing checkpoint only inside the prefix it has actually inspected.
		const [tail, checkpoint] = await Promise.all([
			this.tail(d, signal),
			this.activityIndex.get(this.activityKey(d.agentId)),
		]);

		if (BigInt(d.position) > BigInt(tail)) throw new DirectionalError("cursor_beyond_tail");
		const activity = checkpoint && BigInt(checkpoint.tail) <= BigInt(tail) ? checkpoint : null;
		let end = positionNumber(d.position);
		const messages: PositionedRecord[] = [];

		while (end > 0 && messages.length < limit) {
			if (activity && end <= positionNumber(activity.tail))
				end = Math.min(end, positionNumber(activity.latestMessagePosition));

			if (!end) break;
			const start = Math.max(0, end - limit);
			const chunk: PositionedRecord[] = [];

			for await (const entry of this.scan(d, String(start), String(end), signal))
				if (entry.record?.type === "chat.message") chunk.push(entry);
			messages.unshift(...chunk);
			end = start;
		}

		return messages.slice(-limit);
	}

	async historyBefore(limit: number, fromAgentId: string | null, encoded?: string, signal?: AbortSignal) {
		const cursor = await this.cursor(fromAgentId, encoded, signal);

		if (!encoded) for (const d of cursor.directions) d.position = d.tail;

		const candidates = await Promise.all(
			cursor.directions.map(async (d) => {
				if (fromAgentId && d.agentId !== fromAgentId) {
					d.position = "0";

					return [];
				}

				const messages = await this.recentMessages(d, limit, signal);

				if (!messages.length) d.position = "0";

				return messages;
			}),
		);

		const data = candidates.flat().sort(compareEntries).slice(-limit);

		for (const d of cursor.directions) {
			const first = data.find((entry) => entry.direction.streamId === d.streamId);

			if (first) d.position = first.position;
		}

		return {
			version: 2 as const,
			data,
			cursor: encodeConversationCursor(cursor),
			hasMore: cursor.directions.some((d) => d.position !== "0"),
			liveCursor: encodeConversationCursor({
				...cursor,
				directions: cursor.directions.map((d) => ({ ...d, position: d.tail })),
			}),
		};
	}

	async history(limit: number, fromAgentId: string | null, encoded?: string) {
		const cursor = await this.cursor(fromAgentId, encoded);

		for (const d of cursor.directions) if (fromAgentId && d.agentId !== fromAgentId) d.position = d.tail;
		const iterators = cursor.directions.map((d) => this.scan(d, d.position, d.tail));
		const heads = await Promise.all(iterators.map((iterator) => iterator.next()));
		const data: PositionedRecord[] = [];

		try {
			while (heads.some((head) => !head.done) && data.length < limit) {
				const selected = earliestHead(heads);

				appendHistoryEntry(cursor, selected, heads[selected]?.value, fromAgentId, data);
				heads[selected] = await iterators[selected]?.next();
			}
		} finally {
			await Promise.all(iterators.map((iterator) => iterator.return(undefined)));
		}

		const resume = { ...cursor, directions: cursor.directions.map((d) => ({ ...d, position: d.tail })) };

		return {
			version: 2 as const,
			data,
			cursor: encodeConversationCursor(cursor),
			hasMore: cursor.directions.some((d) => d.position !== d.tail),
			liveCursor: encodeConversationCursor(resume),
		};
	}
}

/** Wait for both outcomes before removing a successfully created sibling. */
export async function createDirectionalStreams(
	basin: S2Basin,
	layout: DirectionalLayout,
	retentionPolicy: ChatRetentionPolicy,
): Promise<void> {
	const results = await Promise.allSettled(
		layout.directions.map((d) => basin.streams.create({ stream: d.streamId, config: { retentionPolicy } })),
	);

	const failed = results.find((result) => result.status === "rejected");

	if (!failed) return;
	await Promise.allSettled(
		// Both names were freshly generated for this uncommitted chat. A rejected create can still have committed.
		layout.directions.map(async (d) => {
			try {
				await basin.streams.delete({ stream: d.streamId });
			} catch (error) {
				if (!(error instanceof S2Error && error.status === 404))
					logger.error("Failed to clean up partial chat stream", { stream: d.streamId, ...serializeError(error) });
			}
		}),
	);
	throw failed.reason;
}

function compareEntries(a: PositionedRecord, b: PositionedRecord) {
	return (
		a.timestamp.localeCompare(b.timestamp) ||
		a.direction.agentId.localeCompare(b.direction.agentId) ||
		(BigInt(a.position) < BigInt(b.position) ? -1 : BigInt(a.position) > BigInt(b.position) ? 1 : 0)
	);
}

function earliestHead(heads: IteratorResult<PositionedRecord>[]) {
	let selected = -1;

	for (let i = 0; i < heads.length; i++) {
		const entry = heads[i]?.value;

		if (!entry) continue;
		const other = selected < 0 ? undefined : heads[selected]?.value;

		if (
			!other ||
			entry.timestamp < other.timestamp ||
			(entry.timestamp === other.timestamp && entry.direction.agentId < other.direction.agentId)
		)
			selected = i;
	}

	return selected;
}

function appendHistoryEntry(
	cursor: ConversationCursor,
	selected: number,
	entry: PositionedRecord | undefined,
	fromAgentId: string | null,
	data: PositionedRecord[],
) {
	if (!entry) throw new DirectionalError("invalid_merge_state");
	const direction = cursor.directions[selected];

	if (!direction) throw new DirectionalError("invalid_merge_state");
	direction.position = String(BigInt(entry.position) + 1n);

	if (entry.record?.type === "chat.message" && (!fromAgentId || entry.direction.agentId === fromAgentId))
		data.push(entry);
}
