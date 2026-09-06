import { S2Error } from "@s2-dev/streamstore";
import { AppendPositionMismatch, StreamError } from "./errors";
import type { StreamReplica } from "./replica";

/** Stable import IDs and part numbers make operator restarts safe, including lost append receipts. */
export async function appendImportRecord<State>(input: {
	replica: StreamReplica<State>;
	exists: (state: Readonly<State>) => boolean;
	body: string;
}) {
	for (let attempt = 0; attempt < 12; attempt++) {
		await input.replica.fresh();
		if (input.replica.inspect(input.exists)) return;
		try {
			const receipt = await input.replica.backend.append(input.body, input.replica.nextSeqNum);
			await input.replica.catchUp(receipt.nextSeqNum);
			return;
		} catch (error) {
			if (error instanceof AppendPositionMismatch) continue;
			if (error instanceof StreamError || (error instanceof S2Error && error.status < 500 && error.status !== 429))
				throw error;
			if (attempt === 11) throw error;
			await new Promise<void>((resolve) => setTimeout(resolve, Math.min(50 * 2 ** attempt, 1000)));
		}
	}
	throw new StreamError("stream_unavailable", "Import could not acquire a stream position.", 503);
}
/** Keep each part comfortably below S2's record/batch limit, including its envelope. */
export function chunkImport<T>(entries: T[], maxBytes = 750 * 1024): T[][] {
	const parts: T[][] = [];
	let part: T[] = [];
	let size = 2;
	for (const entry of entries) {
		const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
		if (bytes > maxBytes) throw new Error("An import entry exceeds the stream record limit");
		if (size + bytes > maxBytes) {
			parts.push(part);
			part = [];
			size = 2;
		}
		part.push(entry);
		size += bytes;
	}
	if (part.length) parts.push(part);
	return parts;
}
