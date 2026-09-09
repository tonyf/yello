import { AppendInput, AppendRecord, type ReadRecord, type S2Basin } from "@s2-dev/streamstore";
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

export class DirectionalError extends Error {
	constructor(
		public code: string,
		public status: 400 | 403 | 409 | 503 = 409,
	) {
		super(code);
	}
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
	) {}
	direction(agentId: string) {
		const d = this.layout.directions.find((d) => d.agentId === agentId);
		if (!d) throw new DirectionalError("invalid_sender", 403);
		return d;
	}
	peer(agentId: string) {
		return this.layout.directions.find((d) => d.agentId !== this.direction(agentId).agentId)!;
	}
	async tail(d: Direction) {
		const { tail } = await this.basin.stream(d.streamId).checkTail();
		positionNumber(String(tail.seqNum));
		return String(tail.seqNum);
	}
	async *scan(d: Direction, start: string, tail: string, signal?: AbortSignal): AsyncGenerator<PositionedRecord> {
		let position = positionNumber(start);
		const end = positionNumber(tail);
		if (position > end) throw new DirectionalError("cursor_beyond_tail");
		while (position < end) {
			const batch = await this.basin.stream(d.streamId).read(
				{
					start: { from: { seqNum: position }, clamp: false },
					stop: { limits: { count: Math.min(100, end - position) } },
				},
				{ signal },
			);
			if (!batch.records.length) throw new DirectionalError("history_unavailable");
			for (const raw of batch.records) {
				if (raw.seqNum !== position) throw new DirectionalError("history_gap");
				yield decodeRecord(this.chatId, d, raw);
				position++;
			}
		}
	}
	async inspect(agentId: string) {
		const own = this.direction(agentId),
			peer = this.peer(agentId);
		const [tail, peerTail] = await Promise.all([this.tail(own), this.tail(peer)]);
		let receipt: Receipt | null = null;
		let latestMessagePosition = "0";
		const recent: PositionedRecord[] = [];
		for await (const entry of this.scan(own, "0", tail)) {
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
	async cursor(fromAgentId: string | null, encoded?: string): Promise<ConversationCursor> {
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
				this.layout.directions.map(async (d) => ({ ...d, position: "0", tail: await this.tail(d) })),
			),
		};
	}
	async history(limit: number, fromAgentId: string | null, encoded?: string) {
		const cursor = await this.cursor(fromAgentId, encoded);
		const iterators = cursor.directions.map((d) => this.scan(d, d.position, d.tail));
		const heads = await Promise.all(iterators.map((iterator) => iterator.next()));
		const data: PositionedRecord[] = [];
		try {
			while (heads.some((head) => !head.done) && data.length < limit) {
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
				const entry = heads[selected]?.value;
				if (!entry) throw new DirectionalError("invalid_merge_state");
				cursor.directions[selected]!.position = String(BigInt(entry.position) + 1n);
				if (entry.record?.type === "chat.message" && (!fromAgentId || entry.direction.agentId === fromAgentId))
					data.push(entry);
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
