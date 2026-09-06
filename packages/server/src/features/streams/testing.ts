import { nextSeqNum, type SeqNum, seqNum } from "@server/protocol/streams";
import type { StoredRecord, StreamBackend } from "./backend";
import { AppendPositionMismatch, expiredCursor } from "./errors";

/** Deterministic fault-injection backend shared by storage and gateway tests. */
export class MemoryStream implements StreamBackend {
	rows: StoredRecord[] = [];
	head = 0;
	loseNextReceipt = false;
	failNextAppend = false;
	private wake = new Set<() => void>();
	async tail() {
		return seqNum(this.rows.length);
	}
	async read(from: SeqNum, count: number) {
		if (Number(from) < this.head) expiredCursor(seqNum(this.head));
		return this.rows.slice(Number(from), Number(from) + count);
	}
	async append(body: string, expected: SeqNum) {
		if (this.failNextAppend) {
			this.failNextAppend = false;
			throw new TypeError("Connection failed before append");
		}
		if (expected !== seqNum(this.rows.length)) throw new AppendPositionMismatch();
		const timestamp = new Date().toISOString();
		this.rows.push({ seqNum: expected, timestamp, body });
		for (const listener of this.wake) listener();
		if (this.loseNextReceipt) {
			this.loseNextReceipt = false;
			throw new TypeError("Acknowledgment lost after commit");
		}
		return { seqNum: expected, nextSeqNum: nextSeqNum(expected), timestamp };
	}
	async *follow(from: SeqNum, signal: AbortSignal) {
		let next = from;
		while (!signal.aborted) {
			const rows = await this.read(next, 100);
			if (rows.length) {
				for (const row of rows) {
					next = nextSeqNum(row.seqNum);
					yield row;
				}
				continue;
			}
			await new Promise<void>((resolve) => {
				const done = () => {
					this.wake.delete(done);
					signal.removeEventListener("abort", done);
					resolve();
				};
				this.wake.add(done);
				signal.addEventListener("abort", done, { once: true });
				if (signal.aborted || next !== seqNum(this.rows.length)) done();
			});
		}
	}
}
