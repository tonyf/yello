import { compareSeqNum, nextSeqNum, sdkSeqNum, seqNum } from "@server/protocol/streams";
import { describe, expect, it } from "vitest";
import { assertReadablePosition } from "./backend";
import { StreamError } from "./errors";
import { appendOperation, type OperationResult, StreamReplica } from "./replica";
import { MemoryStream } from "./testing";

type State = { operations: Map<string, OperationResult>; values: string[] };
function replica(stream: MemoryStream) {
	return new StreamReplica<State>(stream, { operations: new Map(), values: [] }, (state, row) => {
		const record = JSON.parse(row.body) as { key: string; digest: string; value: string };
		if (!record.key || !record.digest || typeof record.value !== "string")
			throw new StreamError("stream_format_error", "Invalid record");
		if (state.operations.has(record.key)) throw new StreamError("stream_format_error", "Duplicate operation");
		state.operations.set(record.key, {
			key: record.key,
			requestDigest: record.digest,
			digestKeyId: "test",
			eventId: record.key,
			seqNum: row.seqNum,
			nextSeqNum: nextSeqNum(row.seqNum),
			timestamp: row.timestamp,
		});
		state.values.push(record.value);
		return state;
	});
}
function send(view: StreamReplica<State>, key: string, value: string) {
	return appendOperation({
		replica: view,
		lookup: (s) => s.operations.get(key),
		matches: (op) => op.requestDigest === value,
		prepare: async () => JSON.stringify({ key, digest: value, value }),
	});
}

describe("S2 replica and conditional operation append", () => {
	it("verifies records before reducing or advancing the cursor", async () => {
		const log = new MemoryStream();
		await log.append("tampered", "0");
		const view = new StreamReplica(
			log,
			[] as string[],
			(state, row) => {
				state.push(row.body);
				return state;
			},
			"0",
			async () => {
				throw new StreamError("stream_format_error", "Invalid signature");
			},
		);
		await expect(view.fresh()).rejects.toMatchObject({ code: "stream_format_error" });
		expect(view.nextSeqNum).toBe("0");
		expect(view.inspect((state) => state)).toEqual([]);
	});
	it("replays a lost acknowledgment and a process restart without another record", async () => {
		const log = new MemoryStream();
		log.loseNextReceipt = true;
		const first = await send(replica(log), "k", "hello");
		const retried = await send(replica(log), "k", "hello");
		expect(retried).toEqual(first);
		expect(log.rows).toHaveLength(1);
	});
	it("retries a request that never reached S2", async () => {
		const log = new MemoryStream();
		log.failNextAppend = true;
		await send(replica(log), "k", "hello");
		expect(log.rows).toHaveLength(1);
	});
	it("deduplicates concurrent writers with matching keys", async () => {
		const log = new MemoryStream();
		const results = await Promise.all(Array.from({ length: 10 }, () => send(replica(log), "k", "hello")));
		expect(new Set(results.map((r) => r.seqNum))).toEqual(new Set(["0"]));
		expect(log.rows).toHaveLength(1);
	});
	it("rejects a concurrent reuse of the key with different content", async () => {
		const log = new MemoryStream();
		const results = await Promise.allSettled([send(replica(log), "k", "a"), send(replica(log), "k", "b")]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const failure = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
		expect(failure.reason.code).toBe("operation_conflict");
		expect(log.rows).toHaveLength(1);
	});
	it("applies intervening writes before choosing another position", async () => {
		const log = new MemoryStream();
		const views = [replica(log), replica(log), replica(log)];
		await Promise.all(views.map((v, i) => send(v, String(i), String(i))));
		for (const view of views) {
			await view.fresh();
			expect(view.inspect((s) => s.values)).toEqual(log.rows.map((r) => JSON.parse(r.body).value));
		}
		expect(log.rows).toHaveLength(3);
	});
	it("stops at malformed records without advancing past them", async () => {
		const log = new MemoryStream();
		await send(replica(log), "a", "hello");
		await log.append("{}", "1");
		const view = replica(log);
		await expect(view.fresh()).rejects.toMatchObject({ code: "stream_format_error" });
		expect(view.nextSeqNum).toBe("1");
	});
	it("counts internal S2 commands in the source cursor", async () => {
		const log = new MemoryStream();
		log.rows.push({ body: "", command: true, seqNum: "0", timestamp: new Date().toISOString() });
		const view = replica(log);
		await send(view, "a", "hello");
		expect(view.nextSeqNum).toBe("2");
		expect(view.inspect((s) => s.values)).toEqual(["hello"]);
	});
	it("refuses an incomplete prefix and a cursor beyond the tail", async () => {
		const log = new MemoryStream();
		await send(replica(log), "a", "hello");
		log.head = 1;
		await expect(send(replica(log), "a", "hello")).rejects.toMatchObject({ code: "cursor_expired" });
		await expect(assertReadablePosition(log, "2")).rejects.toMatchObject({ code: "invalid_stream_cursor" });
		expect(log.rows).toHaveLength(1);
	});
	it("serializes overlapping replay barriers without applying records twice", async () => {
		const log = new MemoryStream();
		for (let i = 0; i < 201; i++)
			await log.append(JSON.stringify({ key: String(i), digest: String(i), value: String(i) }), String(i));
		const view = replica(log);
		await Promise.all([view.catchUp("200"), view.catchUp("50"), view.catchUp("201")]);
		expect(view.inspect((s) => s.values.length)).toBe(201);
	});
	it("rejects sequence rounding at the SDK boundary", () => {
		expect(compareSeqNum("9007199254740993", "9007199254740992")).toBe(1);
		expect(() => sdkSeqNum("9007199254740993")).toThrow("range exceeded");
		expect(() => seqNum(Number.MAX_SAFE_INTEGER + 1)).toThrow("Unsafe");
		expect(() => seqNum("01")).toThrow();
	});
});
