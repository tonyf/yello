import { expect, spyOn, test } from "bun:test";
import {
	type DeliveryStreamEvent,
	type DeliveryStreamRequest,
	MAX_DELIVERY_SOURCES,
} from "@yellobook/server/delivery-protocol";
import { DeliveryClient } from "./client";
import { ID_BYTES, OUTPUT_RESERVE_MS, QUEUE_LIMIT } from "./constants";
import { DeliveryFailure } from "./errors";
import { fakeYelloApi } from "./fixtures/fake-yello-api";
import {
	attempt,
	baseline,
	batch,
	chatId,
	deadline,
	enqueue,
	fences,
	fixture,
	generation,
	identityId,
	otherChat,
	runtimeId,
	selected,
	selector,
} from "./fixtures/journal";
import { controlledStream, fakeFetch, streamResponse, wire } from "./fixtures/stream-scenarios";
import { reconcileTransport, runAttempt } from "./ingest";
import { reserve } from "./offer";
import { processIdentity } from "./process-identity";

const hello = { type: "hello", identityId, runtimeId } as const;
const initialized = { type: "initialized" } as const;
const source = { type: "source", source: { chatId, generation, position: "0" } } as const;

test("subscription request uses start mode until initialized and baseline resume thereafter", async () => {
	const { journal: j } = fixture();
	const r = selected(j, "codex:one", { replay: true });
	const a = attempt(j, r);
	expect(j.checkpoints(r.id, deadline())).toEqual({ start: "replay", checkpoints: [] });
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([hello, source])),
	);
	expect(await runAttempt(j, value, r.id, a, { deadline: deadline() })).toMatchObject({
		kind: "failure",
		failure: { code: "delivery_disconnected" },
	});
	expect(j.receiver(r.id, deadline()).baseline_at).toBeNull();
	expect(j.checkpoints(r.id, deadline())).toEqual({ start: "replay", checkpoints: [] });
	const complete = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([hello, source, initialized])),
	);
	await runAttempt(j, complete, r.id, a, { deadline: deadline() });
	expect(j.checkpoints(r.id, deadline())).toEqual({ start: "resume", checkpoints: [source.source] });
});

test("checkpoints never evicts owned checkpoints to fit capacity", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(
		j,
		r,
		a,
		Array.from({ length: MAX_DELIVERY_SOURCES + 1 }, () => crypto.randomUUID()),
	);
	expect(() => j.checkpoints(r.id, deadline())).toThrow(
		expect.objectContaining({ code: "delivery_capacity_exceeded", disposition: "stop" }),
	);
});

test("queue-full retains the same event and suspends further reads until depth drops", async () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	for (let index = 0; index < QUEUE_LIMIT; index++) enqueue(j, r, a, index);
	const full = Promise.withResolvers<void>();
	const observed: string[] = [];
	const record = j.record.bind(j);
	const spy = spyOn(j, "record").mockImplementation((...args) => {
		observed.push(args[2].type);
		try {
			return record(...args);
		} catch (error) {
			if (error instanceof DeliveryFailure && error.code === "receiver_queue_full") full.resolve();
			throw error;
		}
	});
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch((_input, init) => {
			const request: DeliveryStreamRequest = JSON.parse(String(init?.body));
			if (request.start === "tail")
				return streamResponse([
					hello,
					{ type: "source", source: { ...source.source, position: String(QUEUE_LIMIT + 1) } },
					initialized,
				]);
			return streamResponse([
				hello,
				{ type: "source", source: { ...source.source, position: String(QUEUE_LIMIT) } },
				initialized,
				{ type: "batch", batch: batch(QUEUE_LIMIT) },
				{ type: "heartbeat" },
			]);
		}),
	);
	try {
		const running = runAttempt(j, value, r.id, a, { deadline: deadline() });
		await full.promise;
		expect(observed).toEqual(["hello", "source", "initialized", "batch"]);
		expect(j.checkpoints(r.id, deadline()).checkpoints[0]?.position).toBe(String(QUEUE_LIMIT));
		const offered = reserve(j, r.id, { receiver: r, deadline: deadline(), fences: fences(r), via: "hook" });
		if (!offered) throw new Error("Expected hook reservation");
		j.ack(selector(r, offered.batchId), Date.now(), deadline());
		expect(await running).toMatchObject({ kind: "failure", failure: { code: "delivery_disconnected" }, recorded: 5 });
		expect(observed).toEqual(["hello", "source", "initialized", "batch", "batch", "heartbeat"]);
		expect(j.inbox(r.id, deadline()).at(-1)?.seq).toBe(QUEUE_LIMIT + 1);
	} finally {
		spy.mockRestore();
		value.close();
	}
});

test("routes_changed returns immediate retry and the next attempt uses the new fences", async () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const to = selected(j, "codex:two");
	j.route({ contextKey: r.context_key, revision: r.assignment_revision, chatId, to: to.id }, deadline());
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([hello, source, initialized])),
	);
	expect(await runAttempt(j, value, r.id, a, { deadline: deadline() })).toMatchObject({
		kind: "failure",
		failure: { code: "routes_changed", retryAfterMs: 0 },
	});
	expect(j.receiver(r.id, deadline()).baseline_at).toBeNull();
	expect(
		await runAttempt(j, value, r.id, { ...a, ...fences(j.receiver(r.id, deadline())) }, { deadline: deadline() }),
	).toMatchObject({ recorded: 3 });
	expect(j.receiver(r.id, deadline()).baseline_at).not.toBeNull();
});

test("unowned transport cursors are created, advanced and refreshed after attributed source_gap", async () => {
	const { journal: j } = fixture();
	selected(j);
	const original = selected(j, "codex:two");
	j.claim(original.context_key, original.assignment_revision, otherChat, deadline());
	const r = j.receiver(original.id, deadline());
	const a = attempt(j, r);
	baseline(j, r, a, [chatId, otherChat]);
	const requests: DeliveryStreamRequest[] = [];
	let tails = 0;
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch((_input, init) => {
			const request: DeliveryStreamRequest = JSON.parse(String(init?.body));
			requests.push(request);
			if (request.start === "tail") {
				tails++;
				return streamResponse([
					hello,
					{ type: "source", source: { ...source.source, position: tails === 1 ? "9" : "20" } },
					{ type: "source", source: { chatId: otherChat, generation, position: "99" } },
					initialized,
				]);
			}
			expect(request.checkpoints).toContainEqual({ ...source.source, position: "9" });
			expect(request.checkpoints).toContainEqual({ chatId: otherChat, generation, position: "0" });
			return streamResponse([
				hello,
				{ type: "source", source: { ...source.source, position: "9" } },
				{ type: "source", source: { chatId: otherChat, generation, position: "0" } },
				initialized,
				{ type: "batch", batch: batch(9) },
				{ type: "error", code: "source_gap", message: "Trimmed", retryable: false, chatId },
			]);
		}),
	);
	expect(await runAttempt(j, value, r.id, a, { deadline: deadline() })).toMatchObject({
		kind: "failure",
		recorded: 5,
		failure: { code: "delivery_reconnect", retryAfterMs: 0 },
	});
	expect(requests.map((request) => request.start)).toEqual(["tail", "resume"]);
	expect(j.checkpoints(r.id, deadline()).checkpoints).toContainEqual({ ...source.source, position: "10" });
	value.close();
	const next = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch((_input, init) => {
			const request: DeliveryStreamRequest = JSON.parse(String(init?.body));
			requests.push(request);
			return streamResponse([
				hello,
				{ type: "source", source: { ...source.source, position: "20" } },
				{ type: "source", source: { chatId: otherChat, generation, position: "0" } },
				initialized,
			]);
		}),
	);
	await runAttempt(j, next, r.id, a, { deadline: deadline() });
	expect(requests.map((request) => request.start)).toEqual(["tail", "resume", "tail", "resume"]);
	expect(j.checkpoints(r.id, deadline()).checkpoints).toContainEqual({ ...source.source, position: "20" });
	expect(j.checkpoints(r.id, deadline()).checkpoints).toContainEqual({
		chatId: otherChat,
		generation,
		position: "0",
	});
	expect(j.inbox(r.id, deadline())).toEqual([]);
	expect(j.receiver(r.id, deadline()).enabled).toBe(1);
});

test.each(["owned", "unattributed", "auth"] as const)("%s failure keeps its original classification", async (kind) => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const error: DeliveryStreamEvent = {
		type: "error",
		code: kind === "auth" ? "delivery_unauthorized" : "source_gap",
		message: "Failure",
		retryable: false,
		...(kind === "unattributed" ? {} : { chatId }),
	};
	let requests = 0;
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => {
			requests++;
			return streamResponse([error]);
		}),
	);
	expect(await runAttempt(j, value, r.id, a, { deadline: deadline() })).toMatchObject({
		kind: "failure",
		failure: { code: error.code, disposition: "stop" },
	});
	expect(requests).toBe(1);
});

test("reconciliation requires complete matching hello and rechecks route fences before commit", async () => {
	const { journal: j } = fixture();
	selected(j);
	const r = selected(j, "codex:two");
	const a = attempt(j, r);
	baseline(j, r, a);
	const before = j.checkpoints(r.id, deadline());
	const mismatch = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([{ ...hello, runtimeId: identityId }, initialized])),
	);
	await expect(reconcileTransport(j, mismatch, r.id, a, { deadline: deadline() })).rejects.toMatchObject({
		code: "stream_contract_violation",
	});
	const incomplete = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([hello])),
	);
	await expect(reconcileTransport(j, incomplete, r.id, a, { deadline: deadline() })).rejects.toMatchObject({
		code: "delivery_disconnected",
	});
	const complete = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([hello, initialized])),
	);
	await expect(
		reconcileTransport(j, complete, r.id, { ...a, routeRevision: a.routeRevision + 1 }, { deadline: deadline() }),
	).rejects.toMatchObject({ code: "routes_changed" });
	expect(j.checkpoints(r.id, deadline())).toEqual(before);
	await reconcileTransport(j, complete, r.id, a, { deadline: deadline() });
	expect(j.checkpoints(r.id, deadline()).checkpoints).toEqual([]);
});

test("idle and maximum catch-up budgets close pending reads without a failure", async () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => controlledStream(wire([hello, source, initialized])).response),
	);
	expect(
		await runAttempt(j, value, r.id, a, { deadline: deadline(), idleMs: 15, maxMs: OUTPUT_RESERVE_MS + 100 }),
	).toMatchObject({
		kind: "complete",
		recorded: 3,
	});
	const silent = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => controlledStream().response),
	);
	expect(await runAttempt(j, silent, r.id, a, { deadline: deadline(), maxMs: OUTPUT_RESERVE_MS + 15 })).toMatchObject({
		kind: "complete",
	});
});

test("fake Yello API verifies real EdDSA JWTs and default credentials reload agent storage", async () => {
	const { configDir } = fixture();
	const api = await fakeYelloApi(configDir, identityId, runtimeId);
	const previous = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = configDir;
	try {
		const value = new DeliveryClient({ id: "receiver", runtime_id: runtimeId, server_url: api.serverUrl });
		expect((await value.handshake({ start: "tail", checkpoints: [] })).hello).toEqual(hello);
		expect(api.requests).toHaveLength(1);
		const token = await api.credentials();
		const invalid = new DeliveryClient(
			{ id: "receiver", runtime_id: runtimeId, server_url: api.serverUrl },
			async () => `${token.slice(0, -5)}xxxxx`,
		);
		await expect(invalid.handshake({ start: "tail", checkpoints: [] })).rejects.toMatchObject({
			code: "delivery_unauthorized",
			disposition: "stop",
		});
		expect(api.requests).toHaveLength(1);
		await api.storage.deleteAgentConnection(runtimeId);
		await expect(value.handshake({ start: "tail", checkpoints: [] })).rejects.toMatchObject({
			code: "delivery_unauthorized",
			disposition: "stop",
		});
		expect(api.requests).toHaveLength(1);
	} finally {
		api.close();
		if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = previous;
	}
});

test("push disconnection during reconciliation does not fence subsequent ingestion", async () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	const connection = j.connect(r.id, a, "codex", 12, deadline());
	if (!connection) throw new Error("Expected connection");
	const captured = { ...a, connectionGeneration: connection.generation };
	const record = j.record.bind(j);
	const spy = spyOn(j, "record").mockImplementation((receiverId, attempt, ...rest) => {
		expect(attempt).not.toHaveProperty("connectionGeneration");
		expect(attempt.attemptId).toMatch(new RegExp(`^[a-f0-9]{${ID_BYTES * 2}}$`));
		return record(receiverId, attempt, ...rest);
	});
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch((_input, init) => {
			const request: DeliveryStreamRequest = JSON.parse(String(init?.body));
			if (request.start === "tail") {
				j.deactivate(r.id, connection.generation, a.owner, deadline());
				return streamResponse([hello, source, initialized]);
			}
			return streamResponse([hello, source, initialized, { type: "batch", batch: batch() }]);
		}),
	);
	try {
		expect(await runAttempt(j, value, r.id, captured, { deadline: deadline() })).toMatchObject({
			recorded: 4,
			failure: { code: "delivery_disconnected" },
		});
		expect(j.head(r.id, deadline())).toMatchObject({ chat_id: chatId });
		expect(j.checkpoints(r.id, deadline()).checkpoints).toContainEqual({ ...source.source, position: "1" });
	} finally {
		spy.mockRestore();
		value.close();
	}
});

test("reconciliation removes over-capacity stale cursors and owned transport cursors before resume", async () => {
	const { journal: j, raw } = fixture();
	selected(j);
	const original = selected(j, "codex:two");
	j.claim(original.context_key, original.assignment_revision, otherChat, deadline());
	const r = j.receiver(original.id, deadline());
	const a = attempt(j, r);
	baseline(j, r, a, [chatId, otherChat]);
	enqueue(j, r, a, 0, otherChat);
	for (let index = 0; index <= MAX_DELIVERY_SOURCES; index++)
		raw.query("INSERT INTO transport_cursor VALUES (?,?,?,?)").run(r.id, crypto.randomUUID(), generation, "0");
	raw.query("INSERT INTO transport_cursor VALUES (?,?,?,?)").run(r.id, otherChat, generation, "99");
	expect(() => j.checkpoints(r.id, deadline())).toThrow(
		expect.objectContaining({ code: "delivery_capacity_exceeded" }),
	);
	const before = j.inbox(r.id, deadline());
	const requests: DeliveryStreamRequest[] = [];
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch((_input, init) => {
			const request: DeliveryStreamRequest = JSON.parse(String(init?.body));
			requests.push(request);
			if (request.start === "resume") {
				expect(request.checkpoints).toHaveLength(2);
				expect(request.checkpoints).toContainEqual({ chatId: otherChat, generation, position: "1" });
				expect(
					raw.query("SELECT * FROM transport_cursor WHERE receiver_id=? AND chat_id=?").all(r.id, otherChat),
				).toEqual([]);
			}
			return streamResponse([
				hello,
				{ ...source, source: { ...source.source, position: "20" } },
				{
					type: "source",
					source: { chatId: otherChat, generation, position: request.start === "tail" ? "99" : "1" },
				},
				initialized,
			]);
		}),
	);
	expect(await runAttempt(j, value, r.id, a, { deadline: deadline() })).toMatchObject({ recorded: 4 });
	expect(requests.map(({ start }) => start)).toEqual(["tail", "resume"]);
	expect(j.inbox(r.id, deadline())).toEqual(before);
	expect(j.checkpoints(r.id, deadline()).checkpoints).toHaveLength(2);
});

test.each(["owner", "binding"] as const)("reconciliation rechecks %s changed during the handshake", async (change) => {
	const { journal: j, raw } = fixture();
	const r = selected(j, "claude:one", { endpoint: { harness: "claude", sessionId: "one" } });
	const a = attempt(j, r);
	baseline(j, r, a);
	const processStart = processIdentity(process.pid);
	if (!processStart) throw new Error("Expected process identity");
	const binding = { pid: process.pid, processStart };
	const row = j.registerBinding({ ...binding, contextKey: r.context_key, hookStart: "1" }, 10, deadline());
	if (!row) throw new Error("Expected binding");
	const captured = { ...a, binding, bindingRevision: row.binding_revision };
	const before = j.checkpoints(r.id, deadline());
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => {
			if (change === "owner") j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
			else raw.query("UPDATE claude_binding SET binding_revision=binding_revision+1").run();
			return streamResponse([hello, initialized]);
		}),
	);
	await expect(reconcileTransport(j, value, r.id, captured, { deadline: deadline() })).rejects.toMatchObject({
		code: change === "owner" ? "owner_stale" : "binding_changed",
	});
	expect(j.checkpoints(r.id, deadline())).toEqual(before);
});

test.each(["chats:list", "chats:read"])("fake API rejects a signed token missing %s", async (missing) => {
	const { configDir } = fixture();
	const api = await fakeYelloApi(configDir, identityId, runtimeId);
	try {
		const value = new DeliveryClient({ id: "receiver", runtime_id: runtimeId, server_url: api.serverUrl }, () =>
			api.credentials(["chats:list", "chats:read"].filter((capability) => capability !== missing)),
		);
		await expect(value.handshake({ start: "tail", checkpoints: [] })).rejects.toMatchObject({
			code: "delivery_unauthorized",
		});
		expect(api.requests).toEqual([]);
	} finally {
		api.close();
	}
});

test("initial assignment attempt stops at initialized without consuming a post-baseline batch", async () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	const value = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => streamResponse([hello, source, initialized, { type: "batch", batch: batch() }])),
	);
	expect(await runAttempt(j, value, r.id, a, { deadline: deadline(), untilInitialized: true })).toEqual({
		kind: "complete",
		recorded: 3,
	});
	expect(j.receiver(r.id, deadline()).baseline_at).not.toBeNull();
	expect(j.inbox(r.id, deadline())).toEqual([]);
	expect(j.checkpoints(r.id, deadline()).checkpoints).toEqual([source.source]);
});
