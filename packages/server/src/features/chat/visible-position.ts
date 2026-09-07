import type { S2Basin } from "@s2-dev/streamstore";
import { sourceStreamName } from "@server/features/streams/backend";
import { verifyRecord } from "@server/features/streams/records";
import { type SourceDescriptor, seqNum } from "@server/protocol/streams";

/** Compatibility history can inspect the retained suffix without rebuilding the durable operation index. */
export async function retainedVisiblePosition(
	basin: S2Basin,
	source: SourceDescriptor,
	tail: number,
	signal?: AbortSignal,
) {
	const stream = basin.stream(sourceStreamName(source));
	let end = tail;
	while (end > 0) {
		let start = Math.max(0, end - 100);
		let latest: number | null = null;
		let earliest: number | null = null;
		while (start < end) {
			const page = await stream.read(
				{
					start: { from: { seqNum: start }, clamp: true },
					stop: { limits: { count: end - start, bytes: 1024 * 1024 }, waitSecs: 0 },
					ignoreCommandRecords: false,
				},
				{ signal },
			);
			if (!page.records.length) break;
			for (const row of page.records) {
				if (row.seqNum >= end) break;
				earliest ??= row.seqNum;
				const record = await verifyRecord(source, {
					seqNum: seqNum(row.seqNum),
					body: row.body,
					timestamp: row.timestamp.toISOString(),
					command: row.headers.length === 1 && row.headers[0]?.[0] === "",
				});
				if (
					record.type === "message" ||
					(record.type === "control" && !(row.headers.length === 1 && row.headers[0]?.[0] === ""))
				)
					latest = row.seqNum;
			}
			const next = (page.records.at(-1)?.seqNum ?? end) + 1;
			if (next <= start) break;
			start = next;
		}
		if (latest !== null) return seqNum(latest);
		// Clamping skipped the expired prefix, so there is nothing older to inspect.
		if (earliest === null || earliest > Math.max(0, end - 100)) return null;
		end = Math.max(0, end - 100);
	}
	return null;
}
