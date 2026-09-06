import { nextSeqNum, type SeqNum, type SourceDescriptor, sameSource } from "@server/protocol/streams";
import type { StreamBackend } from "./backend";
import { AppendPositionMismatch } from "./errors";
import { streamMetric } from "./metrics";
import { checksum, type SnapshotRecord, SnapshotSchema } from "./records";
import type { StreamReplica } from "./replica";

export const SNAPSHOT_MAX_BYTES = 900 * 1024;
/** Hints are optional accelerators. A bad hint always falls back to canonical replay. */
export async function restoreSnapshot<State>(input: {
	backend: StreamBackend;
	source: SourceDescriptor;
	hint: SeqNum | null;
	decode: (value: unknown) => State;
}): Promise<{ state: State; from: SeqNum } | null> {
	if (input.hint === null) return null;
	try {
		const row = (await input.backend.read(input.hint, 1))[0];
		if (!row || row.seqNum !== input.hint || row.command) return null;
		const snapshot = SnapshotSchema.parse(JSON.parse(row.body));
		if (
			!sameSource(input.source, snapshot.source) ||
			snapshot.coversBefore !== row.seqNum ||
			checksum(snapshot.state) !== snapshot.checksum
		)
			return null;
		return { state: input.decode(snapshot.state), from: nextSeqNum(row.seqNum) };
	} catch {
		return null;
	}
}
/** Snapshot state and coversBefore are captured together, then protected by S2's append condition. */
export async function writeSnapshot<State>(input: {
	replica: StreamReplica<State>;
	source: SourceDescriptor;
	encode: (state: Readonly<State>) => unknown;
}): Promise<SeqNum | null> {
	const record = input.replica.inspect((state, coversBefore): SnapshotRecord => {
		const value = input.encode(state);
		return {
			version: 2,
			source: input.source,
			kind: "stream.snapshot",
			createdAt: new Date().toISOString(),
			coversBefore,
			state: value,
			checksum: checksum(value),
		};
	});
	const body = JSON.stringify(record);
	// Never drop old keys to squeeze a snapshot into a record. Full replay remains correct.
	streamMetric("snapshot.bytes", Buffer.byteLength(body));
	if (Buffer.byteLength(body) > SNAPSHOT_MAX_BYTES) {
		streamMetric("snapshot.skipped_oversize", 1);
		return null;
	}
	try {
		const receipt = await input.replica.backend.append(body, record.coversBefore);
		await input.replica.catchUp(receipt.nextSeqNum);
		return receipt.seqNum;
	} catch (error) {
		if (error instanceof AppendPositionMismatch) return null;
		// Resolve a lost acknowledgment without appending a second snapshot.
		const row = (await input.replica.backend.read(record.coversBefore, 1))[0];
		if (row?.body !== body) throw error;
		await input.replica.catchUp(nextSeqNum(record.coversBefore));
		return record.coversBefore;
	}
}
