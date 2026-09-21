import type { AppendInput, ReadRecord, S2Basin } from "@s2-dev/streamstore";
import type { getRedisClient } from "@server/infra/redis";
import {
	type DirectionalRecord,
	newDirectionalLayout,
	positionNumber,
	type Receipt,
} from "@server/protocol/directional";
import { describe, expect, it, vi } from "vitest";
import { DirectionalActivityIndex } from "./directional-activity";
import { createDirectionalStreams, DirectionalStore } from "./directional-store";

function memoryBasin() {
	const streams = new Map<string, { records: ReadRecord[]; fence?: string; trimmed: number }>();

	const state = (name: string) => {
		let s = streams.get(name);

		if (!s) {
			s = { records: [], trimmed: 0 };
			streams.set(name, s);
		}

		return s;
	};

	const basin = {
		stream(name: string) {
			const s = state(name);

			return {
				checkTail: async () => ({ tail: { seqNum: s.records.length, timestamp: new Date() } }),
				read: async (input: { start: { from: { seqNum: number } }; stop: { limits: { count: number } } }) => ({
					records: s.records.slice(
						Math.max(s.trimmed, input.start.from.seqNum),
						input.start.from.seqNum + input.stop.limits.count,
					),
				}),
				append: async (input: AppendInput) => {
					if (input.matchSeqNum !== s.records.length) throw new Error("position_mismatch");

					if (input.fencingToken !== undefined && input.fencingToken !== s.fence) throw new Error("fenced");
					const start = s.records.length;

					for (const r of input.records) {
						if (r.headers?.some(([k, v]) => k === "" && v === "fence")) s.fence = String(r.body);
						s.records.push({
							seqNum: s.records.length,
							body: String(r.body),
							headers: (r.headers as ReadRecord["headers"]) ?? [],
							timestamp: new Date(r.timestamp ?? 0),
						});
					}

					return { start: { seqNum: start }, end: { seqNum: s.records.length } };
				},
			};
		},
	} as unknown as S2Basin;

	return { basin, state };
}

const chatId = crypto.randomUUID(),
	a = crypto.randomUUID(),
	b = crypto.randomUUID();

function setup() {
	const memory = memoryBasin(),
		layout = newDirectionalLayout(chatId, a, b),
		store = new DirectionalStore(memory.basin, chatId, layout);

	for (const d of layout.directions) memory.state(d.streamId).fence = "owner";

	const message = (agentId: string, content: string): DirectionalRecord => ({
		v: 2,
		type: "chat.message",
		chatId,
		authorAgentId: agentId,
		operationId: crypto.randomUUID(),
		recordIndex: 0,
		message: {
			chatId,
			fromAgentId: agentId,
			toAgentId: agentId === a ? b : a,
			content,
			clientMessageId: crypto.randomUUID(),
			contentSha256: "hash",
			signature: { kid: "test", alg: "ES256", value: "sig", createdAt: new Date().toISOString() },
		},
	});

	const receipt = (nextPosition: string): Receipt => ({
		v: 2,
		type: "chat.receipt",
		chatId,
		authorAgentId: a,
		operationId: crypto.randomUUID(),
		recordIndex: 0,
		peerStreamId: store.direction(b).streamId,
		peerGeneration: store.direction(b).generation,
		nextPosition,
		batchId: "batch",
	});

	return { ...memory, store, layout, message, receipt, a, b, chatId };
}

describe("directional S2 storage", () => {
	it("lets peers append independently and fences only the replaced direction", async () => {
		const { store, state, a, b, message } = setup();
		await Promise.all([
			store.append(store.direction(a), "0", "owner", [message(a, "a")]),
			store.append(store.direction(b), "0", "owner", [message(b, "b")]),
		]);
		state(store.direction(a).streamId).fence = "replacement";
		await expect(store.append(store.direction(a), "1", "owner", [message(a, "stale")])).rejects.toThrow("fenced");
		await store.append(store.direction(b), "1", "owner", [message(b, "still active")]);
	});
	it("rejects tokenless appends and never retargets a stale position", async () => {
		const { store, a, message } = setup();
		const d = store.direction(a);
		await expect(store.append(d, "0", "", [message(a, "bad")])).rejects.toThrow("fence_required");
		await store.append(d, "0", "owner", [message(a, "one")]);
		await expect(store.append(d, "0", "owner", [message(a, "two")])).rejects.toThrow("position_mismatch");
		expect(await store.tail(d)).toBe("1");
	});
	it("recovers a receipt even after subsequent messages and fence commands", async () => {
		const { store, a, b, message, receipt, state } = setup();
		await store.append(store.direction(b), "0", "owner", [message(b, "incoming")]);
		await store.append(store.direction(a), "0", "owner", [receipt("1"), message(a, "outgoing")]);
		state(store.direction(a).streamId).records.push({
			seqNum: 2,
			headers: [["", "fence"]],
			body: "owner",
			timestamp: new Date(),
		});
		expect((await store.inspect(a)).receipt?.nextPosition).toBe("1");
	});
	it("keeps snapshot pages stable while both directions append", async () => {
		const { store, a, b, message } = setup();
		await store.append(store.direction(a), "0", "owner", [message(a, "a1")]);
		await store.append(store.direction(b), "0", "owner", [message(b, "b1")]);
		const first = await store.history(1, null);
		await store.append(store.direction(a), "1", "owner", [message(a, "a2")]);
		await store.append(store.direction(b), "1", "owner", [message(b, "b2")]);
		const second = await store.history(1, null, first.cursor);
		expect(new Set([...first.data, ...second.data].map((r) => r.direction.streamId + r.position)).size).toBe(2);
		expect(second.hasMore).toBe(false);
		expect((await store.history(10, a)).data).toHaveLength(2);
		await expect(store.history(10, b, first.cursor)).rejects.toThrow("cursor_source_mismatch");
	});
	it("fails explicitly on trim, malformed records, and generation mismatch", async () => {
		const { store, a, b, message, receipt, state } = setup();
		await store.append(store.direction(a), "0", "owner", [message(a, "one"), message(a, "two")]);
		state(store.direction(a).streamId).trimmed = 1;
		await expect(store.inspect(a)).rejects.toThrow("history_gap");
		expect(() => store.validateReceipt(a, { ...receipt("0"), peerGeneration: crypto.randomUUID() }, "1")).toThrow(
			"generation_mismatch",
		);
		state(store.direction(b).streamId).records.push({ seqNum: 0, body: "bad", headers: [], timestamp: new Date() });
		await expect(store.history(10, null)).rejects.toThrow();
	});
	it("rejects lossy S2 SDK numeric positions", () => {
		expect(() => positionNumber("9007199254740993")).toThrow("unsupported_position");
	});
});

it("captures the peer tail after the own snapshot to preserve receipt causality", async () => {
	const { store, a, b, message, receipt } = setup();
	const tail = store.tail.bind(store);
	vi.spyOn(store, "tail").mockImplementation(async (direction) => {
		if (direction.agentId === a) {
			await Promise.resolve();
			await store.append(store.direction(b), "0", "owner", [message(b, "new")]);
			await store.append(store.direction(a), "0", "owner", [receipt("1")]);
		}

		return tail(direction);
	});
	expect((await store.inspect(a)).receipt?.nextPosition).toBe("1");
});

it("loads bounded newest history pages without gaps or including later appends", async () => {
	const { store, a, b, message } = setup();

	for (const agent of [a, b])
		for (let i = 0; i < 8; i++)
			await store.append(store.direction(agent), String(i), "owner", [message(agent, String(i))]);
	let page = await store.historyBefore(3, null);
	expect(page.data).toHaveLength(3);
	expect(page.hasMore).toBe(true);
	await store.append(store.direction(a), "8", "owner", [message(a, "later")]);
	const entries = [...page.data];

	while (page.hasMore) {
		page = await store.historyBefore(3, null, page.cursor);
		entries.push(...page.data);
	}

	expect(entries).toHaveLength(16);
	expect(new Set(entries.map((r) => r.direction.agentId + r.position)).size).toBe(16);
	expect(entries.some((r) => r.record?.type === "chat.message" && r.record.message.content === "later")).toBe(false);
});

it("cleans up a committed stream whose creation response was lost and its delayed sibling", async () => {
	const layout = newDirectionalLayout(chatId, a, b);
	const deleted: string[] = [];
	const created = new Set<string>();
	const failure = new Error("create failed");

	const basin = {
		streams: {
			create: async ({ stream }: { stream: string }) => {
				if (stream === layout.directions[0].streamId) {
					created.add(stream);
					throw failure;
				}

				await Promise.resolve();
				created.add(stream);
			},
			delete: async ({ stream }: { stream: string }) => {
				deleted.push(stream);
				created.delete(stream);
			},
		},
	} as unknown as S2Basin;

	await expect(createDirectionalStreams(basin, layout, { ageSecs: 864000 })).rejects.toBe(failure);
	expect(new Set(deleted)).toEqual(new Set(layout.directions.map((d) => d.streamId)));
	expect(created.size).toBe(0);
});

it("sender-filtered history does not read a trimmed peer direction", async () => {
	const f = setup();
	await f.store.append(f.store.direction(b), "0", "owner", [f.message(b, "unrelated")]);
	f.state(f.store.direction(b).streamId).trimmed = 1;
	const empty = await f.store.history(1, a);
	expect(empty.data).toEqual([]);
	expect(empty.hasMore).toBe(false);
	await f.store.append(f.store.direction(a), "0", "owner", [f.message(a, "selected"), f.message(a, "next")]);
	const first = await f.store.history(1, a);
	expect(first.data.map((entry) => entry.record?.type)).toEqual(["chat.message"]);
	expect(first.hasMore).toBe(true);
	const second = await f.store.history(1, a, first.cursor);
	expect(second.data[0]?.position).toBe("1");
	expect(second.hasMore).toBe(false);
});

it("checks duplicate operations and receipt progress in the same traversal", async () => {
	const { store, a, b, message, receipt } = setup();
	await store.append(store.direction(b), "0", "owner", [message(b, "peer")]);
	const sent = message(a, "own");
	await store.append(store.direction(a), "0", "owner", [sent, { ...receipt("1"), recordIndex: 1 }]);
	const scan = vi.spyOn(store, "scan");
	const result = await store.inspect(a, crypto.randomUUID());
	expect(result.receipt?.nextPosition).toBe("1");
	expect(scan).toHaveBeenCalledTimes(1);
	await expect(store.inspect(a, sent.operationId)).rejects.toThrow("operation_already_exists");
});

it("indexes activity incrementally across history requests without replaying an inactive chat", async () => {
	const f = setup();
	const own = f.store.direction(a);
	await f.store.append(f.store.direction(b), "0", "owner", [f.message(b, "peer")]);

	for (let start = 0; start < 1200; start += 600)
		await f.store.append(
			own,
			String(start),
			"owner",
			Array.from({ length: 600 }, () => f.message(a, "old")),
		);
	await f.store.append(own, "1200", "owner", [f.receipt("1")]);
	const persisted = new Map<string, string>();

	const backend = () =>
		({
			get: async (key: string) => persisted.get(key) ?? null,
			set: async (key: string, value: string) => {
				persisted.set(key, value);

				return "OK";
			},
		}) as unknown as ReturnType<typeof getRedisClient>;

	const initial = new DirectionalStore(f.basin, f.chatId, f.layout, new DirectionalActivityIndex(backend));
	const first = await initial.activity(a);
	expect(first).toMatchObject({ tail: "1201", latestMessagePosition: "1200", receipt: { nextPosition: "1" } });
	const next = new DirectionalStore(f.basin, f.chatId, f.layout, new DirectionalActivityIndex(backend));
	const scan = vi.spyOn(next, "scan");
	expect(await next.activity(a)).toEqual(first);
	expect(scan).not.toHaveBeenCalled();
	await next.append(own, "1201", "owner", [f.message(a, "new")]);
	expect(await next.activity(a)).toMatchObject({
		tail: "1202",
		latestMessagePosition: "1202",
		receipt: { nextPosition: "1" },
	});
	expect(scan).toHaveBeenLastCalledWith(own, "1201", "1202", undefined);
	await next.append(own, "1202", "owner", [f.receipt("0")]);
	await expect(next.activity(a)).rejects.toThrow("receipt_regression");
	await expect(next.activity(a)).rejects.toThrow("receipt_regression");
	expect(scan).toHaveBeenLastCalledWith(own, "1202", "1203", undefined);
});

it.each(["position", "tail"] as const)("rejects unsafe cursor %s as a client error", async (field) => {
	const f = setup();
	const cursor = await f.store.cursor(null);
	cursor.directions[0]![field] = "99999999999999999999";
	const encoded = btoa(JSON.stringify(cursor));
	await expect(f.store.cursor(null, encoded)).rejects.toMatchObject({ code: "invalid_cursor", status: 400 });
});

it("skips indexed receipt-only directions while paginating recent messages", async () => {
	const f = setup();
	await f.store.append(
		f.store.direction(b),
		"0",
		"owner",
		Array.from({ length: 130 }, () => f.message(b, "incoming")),
	);

	for (let start = 0; start < 5000; start += 1000)
		await f.store.append(
			f.store.direction(a),
			String(start),
			"owner",
			Array.from({ length: 1000 }, () => f.receipt("130")),
		);
	await f.store.activity(a);
	const scan = vi.spyOn(f.store, "scan");
	const first = await f.store.historyBefore(100, null);
	const second = await f.store.historyBefore(100, null, first.cursor);
	expect(first.data).toHaveLength(100);
	expect(second.data).toHaveLength(30);
	expect(second.hasMore).toBe(false);
	expect(new Set([...first.data, ...second.data].map((entry) => entry.position)).size).toBe(130);
	const receiptReads = scan.mock.calls.filter(([d, start, tail]) => d.agentId === a && start !== tail);
	// Reuse the existing activity index; neither backward page replays those control records.
	expect(receiptReads).toEqual([]);
});

it("reads a cold recent page without replaying the full conversation", async () => {
	const f = setup();
	await f.store.append(
		f.store.direction(a),
		"0",
		"owner",
		Array.from({ length: 1000 }, (_, i) => f.message(a, `Message ${i}`)),
	);
	const store = new DirectionalStore(f.basin, f.chatId, f.layout, new DirectionalActivityIndex(() => null));
	const scan = vi.spyOn(store, "scan");
	const first = await store.historyBefore(50, null);
	expect(first.data).toHaveLength(50);
	expect(first.hasMore).toBe(true);
	expect(scan.mock.calls.map(([, start, end]) => [start, end])).toEqual([["950", "1000"]]);
	const second = await store.historyBefore(50, null, first.cursor);
	expect(second.data).toHaveLength(50);
	expect(new Set([...first.data, ...second.data].map((entry) => entry.position)).size).toBe(100);
	expect(scan.mock.calls.at(-1)?.slice(1, 3)).toEqual(["900", "950"]);
});

it("reads new messages beyond a cached receipt-only prefix", async () => {
	const f = setup();
	await f.store.append(f.store.direction(b), "0", "owner", [f.message(b, "Peer")]);
	await f.store.append(
		f.store.direction(a),
		"0",
		"owner",
		Array.from({ length: 100 }, () => f.receipt("1")),
	);
	await f.store.activity(a);
	await f.store.append(f.store.direction(a), "100", "owner", [f.message(a, "New message")]);
	const history = await f.store.historyBefore(10, null);
	expect(history.data.map((entry) => entry.record?.type === "chat.message" && entry.record.message.content)).toEqual(
		expect.arrayContaining(["Peer", "New message"]),
	);
	expect((await f.store.historyBefore(10, null, history.cursor)).hasMore).toBe(false);
});

it("unchanged activity checks only its own tail and does not replay or rewrite the index", async () => {
	const f = setup();
	const index = new DirectionalActivityIndex(() => null);
	const store = new DirectionalStore(f.basin, f.chatId, f.layout, index);
	await store.activity(a);
	const tail = vi.spyOn(store, "tail");
	const scan = vi.spyOn(store, "scan");
	const write = vi.spyOn(index, "set");
	await store.activity(a);
	expect(tail).toHaveBeenCalledExactlyOnceWith(f.layout.directions[0], undefined);
	expect(scan).not.toHaveBeenCalled();
	expect(write).not.toHaveBeenCalled();
});
