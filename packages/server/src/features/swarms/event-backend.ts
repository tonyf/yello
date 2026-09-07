import { setTimeout as delay } from "node:timers/promises";
import { db } from "@server/db";
import { swarmEvent } from "@server/db/schema";
import {
	STREAM_PAGE_BYTES,
	STREAM_PAGE_RECORDS,
	type StoredRecord,
	type StreamBackend,
} from "@server/features/streams/backend";
import { nextSeqNum, type SourceDescriptor, seqNum } from "@server/protocol/streams";
import { and, desc, eq, gte } from "drizzle-orm";

/** A retained transactional event log. Session cursors acknowledge consumption independently. */
export function swarmEventBackend(source: SourceDescriptor): StreamBackend {
	const backend: StreamBackend = {
		async tail(signal) {
			signal?.throwIfAborted();
			const [last] = await db
				.select({ seqNum: swarmEvent.seqNum })
				.from(swarmEvent)
				.where(eq(swarmEvent.sourceId, source.generation))
				.orderBy(desc(swarmEvent.seqNum))
				.limit(1);
			signal?.throwIfAborted();
			return last ? nextSeqNum(seqNum(last.seqNum.toString())) : seqNum("0");
		},
		async read(from, count, signal) {
			signal?.throwIfAborted();
			const rows = await db
				.select()
				.from(swarmEvent)
				.where(and(eq(swarmEvent.sourceId, source.generation), gte(swarmEvent.seqNum, BigInt(from))))
				.orderBy(swarmEvent.seqNum)
				.limit(Math.min(Math.max(count, 1), STREAM_PAGE_RECORDS));
			signal?.throwIfAborted();
			const result: StoredRecord[] = [];
			let bytes = 0;
			for (const row of rows) {
				if (result.length && bytes + Buffer.byteLength(row.body) > STREAM_PAGE_BYTES) break;
				result.push({
					seqNum: seqNum(row.seqNum.toString()),
					body: row.body,
					timestamp: row.createdAt.toISOString(),
				});
				bytes += Buffer.byteLength(row.body);
			}
			return result;
		},
		async append() {
			throw new Error("Swarm events must be committed with their board mutation");
		},
		async *follow(from, signal) {
			let position = from;
			try {
				while (!signal.aborted) {
					const rows = await backend.read(position, STREAM_PAGE_RECORDS, signal);
					for (const row of rows) {
						signal.throwIfAborted();
						yield row;
						position = nextSeqNum(row.seqNum);
					}
					if (!rows.length) await delay(500, undefined, { signal });
				}
			} catch (error) {
				if (!signal.aborted) throw error;
			}
		},
	};
	return backend;
}
