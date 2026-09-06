import { z } from "zod";

/** Exact positions on the wire. The current S2 SDK additionally requires safe JS integers. */
export const SeqNumSchema = z
	.string()
	.regex(/^(0|[1-9][0-9]*)$/)
	.max(20)
	.pipe(z.string().refine((v) => BigInt(v) <= 18_446_744_073_709_551_615n));
export type SeqNum = z.infer<typeof SeqNumSchema>;
export const SourceDescriptorSchema = z.object({
	kind: z.enum(["chat", "swarm"]),
	id: z.uuid(),
	generation: z.uuid(),
});
export type SourceDescriptor = z.infer<typeof SourceDescriptorSchema>;
export type SourcePosition = { source: SourceDescriptor; nextSeqNum: SeqNum };

export function sameSource(a: SourceDescriptor, b: SourceDescriptor) {
	return a.kind === b.kind && a.id === b.id && a.generation === b.generation;
}
export function seqNum(value: number | bigint | string): SeqNum {
	if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Unsafe S2 sequence number");
	return SeqNumSchema.parse(String(value));
}
export function sdkSeqNum(value: SeqNum): number {
	const n = Number(SeqNumSchema.parse(value));
	if (!Number.isSafeInteger(n)) throw new Error("S2 SDK sequence range exceeded; upgrade the SDK before continuing");
	return n;
}
export function nextSeqNum(value: SeqNum): SeqNum {
	return seqNum(BigInt(value) + 1n);
}
export function compareSeqNum(a: SeqNum, b: SeqNum) {
	return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0;
}
