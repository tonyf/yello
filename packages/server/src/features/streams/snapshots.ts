import { randomUUID } from "node:crypto";
import { nextSeqNum, type SeqNum, type SourceDescriptor, sameSource } from "@server/protocol/streams";
import type { StreamBackend } from "./backend";
import { AppendPositionMismatch } from "./errors";
import { streamMetric } from "./metrics";
import { checksum, SnapshotPartSchema, type SnapshotRecord, SnapshotSchema } from "./records";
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
		if (!sameSource(input.source, snapshot.source)) return null;
		let value = snapshot.state;
		if (snapshot.parts) {
			if (BigInt(snapshot.coversBefore) + BigInt(snapshot.parts.count) !== BigInt(row.seqNum)) return null;
			const chunks: Buffer[] = [];
			for (let part = 0; part < snapshot.parts.count; part++) {
				const position = String(BigInt(snapshot.coversBefore) + BigInt(part));
				const chunk = (await input.backend.read(position, 1))[0];
				if (
					!chunk ||
					chunk.command ||
					chunk.seqNum !== position ||
					Buffer.byteLength(chunk.body) > SNAPSHOT_MAX_BYTES
				)
					return null;
				const parsed = SnapshotPartSchema.parse(JSON.parse(chunk.body));
				if (
					!sameSource(input.source, parsed.source) ||
					parsed.snapshotId !== snapshot.parts.snapshotId ||
					parsed.part !== part
				)
					return null;
				chunks.push(Buffer.from(parsed.data, "base64"));
			}
			value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} else if (snapshot.coversBefore !== row.seqNum) return null;
		if (checksum(value) !== snapshot.checksum) return null;
		return { state: input.decode(value), from: nextSeqNum(row.seqNum) };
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
	streamMetric("snapshot.bytes", Buffer.byteLength(body));
	const bodies: string[] = [];
	if (Buffer.byteLength(body) > SNAPSHOT_MAX_BYTES) {
		const data = Buffer.from(JSON.stringify(record.state));
		const chunkBytes = 256 * 1024;
		const count = Math.ceil(data.length / chunkBytes);
		if (count > 2048) return null;
		const snapshotId = randomUUID();
		for (let part = 0; part < count; part++) {
			bodies.push(
				JSON.stringify({
					version: 2,
					source: record.source,
					kind: "stream.snapshot.part",
					createdAt: record.createdAt,
					snapshotId,
					part,
					data: data.subarray(part * chunkBytes, (part + 1) * chunkBytes).toString("base64"),
				}),
			);
		}
		bodies.push(JSON.stringify({ ...record, state: null, parts: { snapshotId, count } }));
	} else bodies.push(body);
	let position = record.coversBefore;
	for (const nextBody of bodies) {
		try {
			await input.replica.backend.append(nextBody, position);
		} catch (error) {
			if (error instanceof AppendPositionMismatch) return null;
			// Resolve ambiguous acknowledgments only when the exact bytes committed.
			const row = (await input.replica.backend.read(position, 1))[0];
			if (row?.body !== nextBody) throw error;
		}
		position = nextSeqNum(position);
	}
	await input.replica.catchUp(position);
	return String(BigInt(position) - 1n);
}
