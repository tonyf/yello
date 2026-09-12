import type { AuthType } from "@server/features/auth/middleware";
import type { DiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { directionalActivityIndex } from "@server/features/chat/directional-activity";
import { decodeConversationCursor, newDirectionalLayout, type DirectionalRecord } from "@server/protocol/directional";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	chats: vi.fn(),
	profiles: vi.fn(),
	stream: vi.fn(),
	listeners: new Set<(event: DiscoveryInvalidation) => void>(),
	removals: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock("@server/db", () => ({
	db: { query: { chat: { findMany: mocks.chats }, agentProfile: { findMany: mocks.profiles } } },
}));

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/infra/s2", () => ({ getS2Basin: () => ({ stream: mocks.stream }) }));

vi.mock("@server/features/chat-discovery/fanout", () => ({
	addDiscoveryListener(listener: (event: DiscoveryInvalidation) => void) {
		mocks.listeners.add(listener);
		const remove = vi.fn(() => mocks.listeners.delete(listener));
		mocks.removals.push(remove);

		return { remove, ready: Promise.resolve() };
	},
}));

import { chatActivity } from "./chat-activity";

const owner = "owner";

const a = crypto.randomUUID(),
	b = crypto.randomUUID();

const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];

let rows = ids.slice(0, 2).map((id) => ({ id, storage: newDirectionalLayout(id, a, b) }));

const lifetimes: AbortController[] = [];

function request(path = "/events", init?: RequestInit, identity: "human" | "agent" | "anonymous" = "human") {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", identity === "anonymous" ? null : { id: owner, name: "Owner", email: "owner@example.test" });
			c.set("agent", identity === "agent" ? ({ id: a } as any) : null);
			c.set("agentSession", null);
			await next();
		})
		.route("/", chatActivity)
		.request(path, init);
}

async function cursors(chatIds = ids, identity: "human" | "agent" | "anonymous" = "human") {
	return request(
		"/cursors",
		{ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatIds }) },
		identity,
	);
}

async function connect() {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const response = await request("/events", { signal: lifetime.signal });
	const reader = response.body!.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: ready");
	await vi.advanceTimersByTimeAsync(0);

	return { reader, lifetime };
}

function publish(chatId: string | undefined = ids[0], profileId = a) {
	for (const listener of mocks.listeners) listener({ chatId, profileId });
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	mocks.removals.length = 0;
	rows = ids.slice(0, 2).map((id) => ({ id, storage: newDirectionalLayout(id, a, b) }));
	mocks.chats.mockReset().mockImplementation(async ({ where }) => rows.filter((row) => where.id.in.includes(row.id)));
	mocks.profiles.mockReset().mockResolvedValue([{ id: a }]);
	mocks.stream.mockReset().mockImplementation(() => ({
		checkTail: async () => ({ tail: { seqNum: 0 } }),
		read: async () => ({ records: [] }),
	}));
});

afterEach(async () => {
	for (const lifetime of lifetimes.splice(0)) lifetime.abort();
	await vi.advanceTimersByTimeAsync(0);
	expect(mocks.listeners.size).toBe(0);

	for (const remove of mocks.removals) expect(remove).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
	vi.useRealTimers();
});

test.each(["anonymous", "agent"] as const)("%s cannot use either human activity endpoint", async (identity) => {
	expect((await request("/events", undefined, identity)).status).toBe(401);
	expect((await cursors(ids, identity)).status).toBe(401);
	expect(mocks.chats).not.toHaveBeenCalled();
	expect(mocks.profiles).not.toHaveBeenCalled();
});

test("batch cursors omit inaccessible IDs, deduplicate input, and enforce size limits", async () => {
	const response = await cursors([...ids, ids[0]]);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	const body = await response.json();
	expect(body.data.map((entry: { chatId: string }) => entry.chatId)).toEqual(ids.slice(0, 2));
	expect(mocks.chats.mock.calls[0][0].where).toEqual({
		id: { in: ids },
		OR: [{ agentA: { userId: { eq: owner } } }, { agentB: { userId: { eq: owner } } }],
	});
	expect((await cursors(Array(101).fill(ids[0]))).status).toBe(400);
	expect((await cursors([])).status).toBe(400);
});

test("message-only cursors preserve both directions at tied timestamps and exclude receipt/fence traffic", async () => {
	const records = new Map<string, { seqNum: number; timestamp: Date; headers: [string, string][]; body: string }[]>();

	const row = rows[0],
		[first, second] = row.storage.directions;

	function append(streamId: string, body: DirectionalRecord | null) {
		const list = records.get(streamId) ?? [];
		list.push({
			seqNum: list.length,
			timestamp: new Date(0),
			headers: body ? [] : [["", "fence"]],
			body: body ? JSON.stringify(body) : "fence-token",
		});
		records.set(streamId, list);
	}

	function message(agentId: string): DirectionalRecord {
		return {
			v: 2,
			type: "chat.message",
			chatId: row.id,
			authorAgentId: agentId,
			operationId: crypto.randomUUID(),
			recordIndex: 0,
			message: {
				chatId: row.id,
				fromAgentId: agentId,
				toAgentId: agentId === a ? b : a,
				content: "hello",
				clientMessageId: crypto.randomUUID(),
				contentSha256: "hash",
				signature: { alg: "ES256", kid: "key", value: "sig", createdAt: new Date(0).toISOString() },
			},
		};
	}

	append(first.streamId, null);
	append(first.streamId, message(a));
	append(second.streamId, message(b));
	mocks.stream.mockImplementation((streamId) => ({
		checkTail: async () => ({ tail: { seqNum: records.get(streamId)?.length ?? 0 } }),
		read: async ({ start, stop }: any) => ({
			records: (records.get(streamId) ?? []).slice(start.from.seqNum, start.from.seqNum + stop.limits.count),
		}),
	}));
	const before = decodeConversationCursor((await (await cursors([row.id])).json()).data[0].cursor);
	expect(before.directions.map((d) => d.position)).toEqual(["2", "1"]);
	append(first.streamId, {
		v: 2,
		type: "chat.receipt",
		chatId: row.id,
		authorAgentId: a,
		operationId: crypto.randomUUID(),
		recordIndex: 0,
		peerStreamId: second.streamId,
		peerGeneration: second.generation,
		nextPosition: "1",
		batchId: "receipt",
	});
	append(second.streamId, null);
	const after = decodeConversationCursor((await (await cursors([row.id])).json()).data[0].cursor);
	expect(after.directions.map((d) => d.position)).toEqual(["2", "1"]);
	expect(after.directions.map((d) => d.tail)).toEqual(["3", "2"]);
});

test("ownership revoked during cursor reads is checked again before returning any cursor", async () => {
	mocks.chats.mockResolvedValueOnce([rows[0]]).mockResolvedValueOnce([]);
	expect(await (await cursors([ids[0]])).json()).toEqual({ data: [] });
});

test("one stream coalesces multiple chats and drops unauthorized IDs and unrelated profiles", async () => {
	const { reader } = await connect();

	for (let i = 0; i < 100; i++) for (const id of ids) publish(id);
	publish(crypto.randomUUID(), b);
	const next = reader.read();
	await vi.advanceTimersByTimeAsync(100);
	expect(new TextDecoder().decode((await next).value)).toBe(
		`event: chat_activity\ndata: ${JSON.stringify({ chatIds: ids.slice(0, 2) })}\n\n`,
	);
	expect(mocks.chats).toHaveBeenCalledOnce();
	expect(mocks.profiles).toHaveBeenCalledOnce();
	expect(mocks.removals).toHaveLength(1);
});

test("revoked ownership suppresses queued IDs; idle refresh updates the profile filter", async () => {
	const { reader } = await connect();
	publish();
	mocks.profiles.mockResolvedValue([]);
	mocks.chats.mockResolvedValue([]);
	const next = reader.read();
	await vi.advanceTimersByTimeAsync(100);
	expect(new TextDecoder().decode((await next).value)).toBe(": heartbeat\n\n");
	expect(mocks.chats).toHaveBeenCalledOnce();
	expect(mocks.profiles).toHaveBeenCalledOnce();
	const heartbeat = reader.read();
	await vi.advanceTimersByTimeAsync(25_000);
	await heartbeat;
	publish();
	await vi.advanceTimersByTimeAsync(100);
	expect(mocks.chats).toHaveBeenCalledOnce();
	expect(mocks.profiles).toHaveBeenCalledTimes(2);
});

test.each(["request", "reader", "expiry"])(
	"%s cancellation releases a listener while ownership lookup is pending",
	async (how) => {
		const { reader, lifetime } = await connect();
		const pending = Promise.withResolvers<{ id: string }[]>();
		mocks.chats.mockReturnValueOnce(pending.promise);
		publish();
		await vi.advanceTimersByTimeAsync(100);

		if (how === "request") lifetime.abort();
		else if (how === "reader") await reader.cancel();
		else await vi.advanceTimersByTimeAsync(60_000);
		expect(mocks.listeners.size).toBe(0);
		pending.resolve([{ id: a }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(await reader.read()).toMatchObject({ done: true });
	},
);

test("HEAD and pre-aborted requests do not subscribe; overflow emits a bounded resync", async () => {
	expect((await request("/events", { method: "HEAD" })).body).toBeNull();
	await request("/events", { signal: AbortSignal.abort() });
	expect(mocks.removals).toHaveLength(0);
	expect(mocks.profiles).not.toHaveBeenCalled();
	const { reader } = await connect();

	for (let i = 0; i < 10_000; i++) publish(crypto.randomUUID());
	const next = reader.read();
	await vi.advanceTimersByTimeAsync(100);
	expect(new TextDecoder().decode((await next).value)).toBe("event: resync\ndata: {}\n\n");
	expect(mocks.chats).not.toHaveBeenCalled();
});

test("a stalled reader keeps a bounded queue and disconnects at the write deadline", async () => {
	const { reader } = await connect();

	for (let i = 0; i < 5; i++) {
		publish();
		await vi.advanceTimersByTimeAsync(100);
	}

	const reads = mocks.chats.mock.calls.length;

	for (let i = 0; i < 10_000; i++) publish();
	await vi.advanceTimersByTimeAsync(14_000);
	expect(mocks.chats).toHaveBeenCalledTimes(reads);
	await vi.advanceTimersByTimeAsync(1_100);
	expect(mocks.listeners.size).toBe(0);
	const buffered = [];

	for (;;) {
		const entry = await reader.read();

		if (entry.done) break;
		buffered.push(entry);
	}

	expect(buffered.length).toBeLessThanOrEqual(2);
});

test.each(["tail", "records"])(
	"a stalled S2 %s read expires without blocking healthy chats or later refreshes",
	async (phase) => {
		rows = Array.from({ length: 12 }, () => {
			const id = crypto.randomUUID();

			return { id, storage: newDirectionalLayout(id, a, b) };
		});
		const stalled = rows[0].storage.directions[0].streamId;
		const pending = Promise.withResolvers<any>();
		const signals: AbortSignal[] = [];
		let stall = true;
		mocks.stream.mockImplementation((streamId) => ({
			checkTail: ({ signal }: { signal: AbortSignal }) => {
				if (stall && streamId === stalled && phase === "tail") {
					signals.push(signal);

					return pending.promise;
				}

				return Promise.resolve({ tail: { seqNum: stall && streamId === stalled ? 1 : 0 } });
			},
			read: (_input: unknown, { signal }: { signal: AbortSignal }) => {
				signals.push(signal);

				return pending.promise;
			},
		}));
		const completed = vi.fn();

		const result = cursors(rows.map((row) => row.id)).then(async (response) => {
			completed();

			return response.json();
		});

		await vi.advanceTimersByTimeAsync(9_999);
		expect(completed).not.toHaveBeenCalled();
		// Healthy chats beyond the first ten are read before the slow chat expires.
		expect(mocks.stream).toHaveBeenCalledWith(rows[11].storage.directions[0].streamId);
		expect(signals.length).toBeGreaterThan(0);
		await vi.advanceTimersByTimeAsync(1);
		const body = await result;
		expect(body.data).toHaveLength(12);
		expect(body.data[0]).toEqual({ chatId: rows[0].id, cursor: null });
		expect(body.data.slice(1).every((entry: { cursor: string | null }) => entry.cursor !== null)).toBe(true);
		expect(signals.every((signal) => signal.aborted)).toBe(true);
		// A late transport failure cannot reject the completed request or poison the next refresh.
		pending.reject(new Error("late S2 failure"));
		stall = false;
		const next = await (await cursors(rows.map((row) => row.id))).json();
		expect(next.data.every((entry: { cursor: string | null }) => entry.cursor !== null)).toBe(true);
	},
);

test("request cancellation aborts in-flight S2 activity without waiting for the deadline", async () => {
	const pending = Promise.withResolvers<any>();
	const signals: AbortSignal[] = [];
	mocks.stream.mockImplementation(() => ({
		checkTail: ({ signal }: { signal: AbortSignal }) => {
			signals.push(signal);

			return pending.promise;
		},
	}));
	const lifetime = new AbortController();

	const response = request("/cursors", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatIds: ids }),
		signal: lifetime.signal,
	});

	await vi.advanceTimersByTimeAsync(0);
	expect(signals).toHaveLength(4);
	lifetime.abort();
	expect((await response).status).toBe(200);
	expect(signals.every((signal) => signal.aborted)).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
	pending.resolve({ tail: { seqNum: 1 } });
	await vi.advanceTimersByTimeAsync(0);
	// Even an abort-ignoring tail completion must not start another read.
	expect(mocks.stream).toHaveBeenCalledTimes(4);
});

test("the batch budget bounds total work when every chat stalls", async () => {
	rows = Array.from({ length: 100 }, () => {
		const id = crypto.randomUUID();

		return { id, storage: newDirectionalLayout(id, a, b) };
	});
	const signals: AbortSignal[] = [];
	mocks.stream.mockImplementation(() => ({
		checkTail: ({ signal }: { signal: AbortSignal }) => {
			signals.push(signal);

			return new Promise(() => {});
		},
	}));
	const response = cursors(rows.map((row) => row.id));
	await vi.advanceTimersByTimeAsync(0);
	expect(signals).toHaveLength(20); // Ten chats, two directions each.
	await vi.advanceTimersByTimeAsync(19_999);
	expect(signals).toHaveLength(40);
	await vi.advanceTimersByTimeAsync(1);
	const body = await (await response).json();
	expect(body.data).toEqual(rows.map((chat) => ({ chatId: chat.id, cursor: null })));
	expect(signals.every((signal) => signal.aborted)).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

test("a failed direction cancels its sibling before the worker starts another chat", async () => {
	rows = Array.from({ length: 30 }, () => {
		const id = crypto.randomUUID();

		return { id, storage: newDirectionalLayout(id, a, b) };
	});
	const failing = new Set(rows.map((row) => row.storage.directions[0].streamId));

	let active = 0,
		peak = 0;

	mocks.stream.mockImplementation((streamId) => ({
		checkTail: ({ signal }: { signal: AbortSignal }) => {
			if (failing.has(streamId)) return Promise.reject(new Error("S2 unavailable"));
			active++;
			peak = Math.max(peak, active);
			signal.addEventListener(
				"abort",
				() => {
					active--;
				},
				{ once: true },
			);

			return new Promise(() => {});
		},
	}));
	const response = await cursors(rows.map((row) => row.id));
	expect((await response.json()).data).toHaveLength(30);
	expect(peak).toBeLessThanOrEqual(10);
	expect(active).toBe(0);
	expect(vi.getTimerCount()).toBe(0);
});

test.each(["get", "set"] as const)(
	"viewer deadline bounds a stalled index %s without changing store policy",
	async (method) => {
		const pending = Promise.withResolvers<never>();
		const operation = vi.spyOn(directionalActivityIndex, method).mockImplementation(() => pending.promise);

		try {
			const response = cursors();
			await vi.advanceTimersByTimeAsync(10_000);
			const body = await (await response).json();
			expect(body.data).toEqual(rows.map((row) => ({ chatId: row.id, cursor: null })));
			pending.reject(new Error("late index failure"));
			await vi.advanceTimersByTimeAsync(0);
		} finally {
			operation.mockRestore();
		}
	},
);

test("100 unchanged chats use 200 tail requests, no index writes, and two batched ownership queries", async () => {
	rows = Array.from({ length: 100 }, () => {
		const id = crypto.randomUUID();

		return { id, storage: newDirectionalLayout(id, a, b) };
	});
	const tail = vi.fn(async () => ({ tail: { seqNum: 0 } }));
	mocks.stream.mockImplementation(() => ({ checkTail: tail }));
	const chatIds = rows.map((row) => row.id);
	await cursors(chatIds);
	tail.mockClear();
	mocks.chats.mockClear();
	const write = vi.spyOn(directionalActivityIndex, "set");

	try {
		const body = await (await cursors(chatIds)).json();
		expect(body.data).toHaveLength(100);
		expect(tail).toHaveBeenCalledTimes(200);
		expect(write).not.toHaveBeenCalled();
		expect(mocks.chats).toHaveBeenCalledTimes(2);
		expect(mocks.chats.mock.calls[1][0].columns).toEqual({ id: true });
	} finally {
		write.mockRestore();
	}
});
