import type { SourceDescriptor } from "@server/protocol/streams";
import { describe, expect, it } from "vitest";
import { StreamReplica } from "./replica";
import { restoreSnapshot, SNAPSHOT_MAX_BYTES, writeSnapshot } from "./snapshots";
import { MemoryStream } from "./testing";

const source: SourceDescriptor = {
	kind: "chat",
	id: "11111111-1111-4111-8111-111111111111",
	generation: "22222222-2222-4222-8222-222222222222",
};
const state = { operations: Array.from({ length: 20000 }, (_, i) => ({ key: String(i), value: "😀".repeat(20) })) };
function view(log: MemoryStream) {
	return new StreamReplica(log, state, (s) => s);
}
const decode = (value: unknown) => value;
describe("partitioned stream snapshots", () => {
	it("restores all keys after the earlier prefix expires, with every record bounded", async () => {
		const log = new MemoryStream();
		await log.append("old", "0");
		const replica = view(log);
		await replica.fresh();
		const hint = await writeSnapshot({ replica, source, encode: (s) => s });
		expect(hint).not.toBeNull();
		expect(log.rows.length).toBeGreaterThan(3);
		expect(log.rows.every((r) => Buffer.byteLength(r.body) <= SNAPSHOT_MAX_BYTES)).toBe(true);
		log.head = 1;
		expect(await restoreSnapshot({ backend: log, source, hint, decode })).toEqual({
			state,
			from: replica.nextSeqNum,
		});
		const chunk = log.rows[1]!;
		const original = chunk.body;
		chunk.body = original.replace('"part":0', '"part":1');
		expect(await restoreSnapshot({ backend: log, source, hint, decode })).toBeNull();
		chunk.body = original;
		log.head = 2;
		expect(await restoreSnapshot({ backend: log, source, hint, decode })).toBeNull();
	});
	it("does not publish a checkpoint when a writer interleaves with its parts", async () => {
		const log = new MemoryStream();
		const append = log.append.bind(log);
		let first = true;
		log.append = async (...args) => {
			const result = await append(...args);
			if (first) {
				first = false;
				await append("concurrent", result.nextSeqNum);
			}
			return result;
		};
		expect(await writeSnapshot({ replica: view(log), source, encode: (s) => s })).toBeNull();
		expect(log.rows.some((r) => JSON.parse(r.body === "concurrent" ? "{}" : r.body).kind === "stream.snapshot")).toBe(
			false,
		);
	});
});
