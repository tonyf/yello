import { expect, spyOn, test } from "bun:test";
import { DeliveryClient } from "./client";
import { QUEUE_LIMIT, REOFFER_MS, RETRY_MAX_MS, TICK_IDLE_MS } from "./constants";
import { ReceiverEngine, retryDelay, wait } from "./engine";
import { DeliveryFailure } from "./errors";
import { ControlledAdapter } from "./fixtures/controlled-adapter";
import {
	attempt,
	baseline,
	batch,
	chatId,
	deadline,
	enqueue,
	fixture,
	generation,
	identityId,
	runtimeId,
	selected,
	selector,
	transition,
} from "./fixtures/journal";
import { controlledStream, fakeFetch, wire } from "./fixtures/stream-scenarios";

function setup() {
	const f = fixture();
	const receiver = selected(f.journal);
	const fences = attempt(f.journal, receiver);
	baseline(f.journal, receiver, fences);
	const abort = new AbortController();
	const adapter = new ControlledAdapter(f.journal);
	const streams: ReturnType<typeof controlledStream>[] = [];
	const client = new DeliveryClient(
		receiver,
		async () => "token",
		fakeFetch((_input, init) => {
			const request = JSON.parse(String(init?.body));
			const position = request.checkpoints[0]?.position ?? "0";
			const stream = controlledStream(
				wire([
					{ type: "hello", identityId, runtimeId },
					{ type: "source", source: { chatId, generation, position } },
					{ type: "initialized" },
				]),
			);
			streams.push(stream);
			return stream.response;
		}),
	);
	const callbacks: Array<(failure: DeliveryFailure) => void> = [];
	const engine = new ReceiverEngine({
		journal: f.journal,
		receiverId: receiver.id,
		fences,
		client,
		signal: abort.signal,
		connect: async (_options, callback) => {
			callbacks.push(callback);
			return adapter;
		},
	});
	return { ...f, receiver, fences, abort, adapter, streams, client, engine, callbacks };
}

test("ingestion continues while the adapter refuses input", async () => {
	const f = setup();
	f.adapter.available = false;
	const recorded = Promise.withResolvers<void>();
	const record = f.journal.record.bind(f.journal);
	const spy = spyOn(f.journal, "record").mockImplementation((...args) => {
		const result = record(...args);
		if (args[2].type === "batch") recorded.resolve();
		return result;
	});
	const run = f.engine.run();
	try {
		await wait(TICK_IDLE_MS, f.abort.signal);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await recorded.promise;
		expect(f.journal.inbox(f.receiver.id, deadline())).toHaveLength(1);
		expect(f.adapter.submitted).toEqual([]);
	} finally {
		f.abort.abort();
		await run;
		spy.mockRestore();
		f.client.close();
	}
});

test("supervision cancels a blocked adapter call and suppresses stale status writes", async () => {
	const f = setup();
	f.adapter.behavior = "block";
	const run = f.engine.run();
	try {
		await f.adapter.waitForSubmit();
		f.journal.enter(
			f.receiver.context_key,
			transition(f.journal, f.receiver, "preference", { preference: "paused" }),
			deadline(),
		);
		const before = f.journal.receiver(f.receiver.id, deadline());
		const at = performance.now();
		await run;
		expect(performance.now() - at).toBeLessThan(TICK_IDLE_MS + 1000);
		expect(f.journal.receiver(f.receiver.id, deadline())).toEqual(before);
		expect(f.journal.connection(f.receiver.id, deadline())?.active).toBe(0);
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

test("routes_changed resubscribes while the native connection stays verified", async () => {
	const f = setup();
	const run = f.engine.run();
	try {
		const probe = await f.adapter.waitForSubmit();
		if (probe.kind !== "probe") throw new Error("Expected probe");
		f.journal.ack(
			{ ...selector(f.receiver, probe.batchId), connectionGeneration: probe.connectionGeneration },
			Date.now(),
			deadline(),
		);
		const next = Promise.withResolvers<void>();
		const checkpoints = f.journal.checkpoints.bind(f.journal);
		const spy = spyOn(f.journal, "checkpoints").mockImplementation((...args) => {
			const value = checkpoints(...args);
			next.resolve();
			return value;
		});
		try {
			f.journal.claim(f.receiver.context_key, f.receiver.assignment_revision, chatId, deadline());
			await next.promise;
			expect(f.journal.connection(f.receiver.id, deadline())).toMatchObject({
				generation: probe.connectionGeneration,
				active: 1,
				verified_at: expect.any(Number),
			});
		} finally {
			spy.mockRestore();
		}
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

test("queue-full retains exactly one event until ack frees capacity", async () => {
	const f = setup();
	f.adapter.available = false;
	for (let i = 0; i < QUEUE_LIMIT; i++) enqueue(f.journal, f.receiver, f.fences, i);
	const full = Promise.withResolvers<void>();
	const committed = Promise.withResolvers<void>();
	const seen: string[] = [];
	const record = f.journal.record.bind(f.journal);
	const spy = spyOn(f.journal, "record").mockImplementation((...args) => {
		seen.push(args[2].type);
		try {
			const value = record(...args);
			if (args[2].type === "batch") committed.resolve();
			return value;
		} catch (error) {
			if (error instanceof DeliveryFailure && error.code === "receiver_queue_full") full.resolve();
			throw error;
		}
	});
	const run = f.engine.run();
	try {
		await wait(TICK_IDLE_MS, f.abort.signal);
		for (const stream of f.streams)
			stream.send(wire([{ type: "batch", batch: batch(QUEUE_LIMIT) }, { type: "heartbeat" }]));
		await full.promise;
		expect(seen.at(-1)).toBe("batch");
		const offer = f.journal.reserve(
			{ receiverId: f.receiver.id, fences: f.fences, via: "hook" },
			Date.now(),
			deadline(),
		);
		if (!offer) throw new Error("Expected offer");
		f.journal.ack(selector(f.receiver, offer.batchId), Date.now(), deadline());
		await committed.promise;
		expect(f.journal.inbox(f.receiver.id, deadline())).toHaveLength(QUEUE_LIMIT);
		expect(f.journal.checkpoints(f.receiver.id, deadline()).checkpoints[0]?.position).toBe(String(QUEUE_LIMIT + 1));
	} finally {
		f.abort.abort();
		await run;
		spy.mockRestore();
		f.client.close();
	}
});

test("ingest stop cancels blocked push without overwriting the ingest failure", async () => {
	const f = setup();
	f.adapter.behavior = "block";
	const run = f.engine.run();
	try {
		await f.adapter.waitForSubmit();
		for (const stream of f.streams)
			stream.send(wire([{ type: "error", code: "source_gap", message: "Trimmed", retryable: false, chatId }]));
		await run;
		expect(f.journal.receiver(f.receiver.id, deadline())).toMatchObject({
			enabled: 0,
			failure: { code: "source_gap", subsystem: "ingest" },
		});
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

test("push stop suppresses reconnects while ingestion remains live", async () => {
	const f = setup();
	f.adapter.behavior = { code: -32602, message: "Rejected" };
	const run = f.engine.run();
	try {
		await f.adapter.waitForSubmit();
		await wait(TICK_IDLE_MS, f.abort.signal);
		expect(f.journal.receiver(f.receiver.id, deadline())).toMatchObject({
			enabled: 1,
			failure: { code: "codex_rejected", subsystem: "push" },
		});
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await wait(TICK_IDLE_MS, f.abort.signal);
		expect(f.adapter.submitted).toHaveLength(1);
		expect(f.journal.inbox(f.receiver.id, deadline())).toHaveLength(1);
		expect(f.journal.receiver(f.receiver.id, deadline()).failure?.subsystem).toBe("push");
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

test("delivery_reconnect retries immediately without invalidating verification", async () => {
	const f = setup();
	const run = f.engine.run();
	try {
		const probe = await f.adapter.waitForSubmit();
		if (probe.kind !== "probe") throw new Error("Expected probe");
		f.journal.ack(
			{ ...selector(f.receiver, probe.batchId), connectionGeneration: probe.connectionGeneration },
			Date.now(),
			deadline(),
		);
		const before = f.streams.length;
		for (const stream of f.streams)
			stream.send(wire([{ type: "error", code: "delivery_reconnect", message: "Rotate", retryable: true }]));
		await wait(TICK_IDLE_MS, f.abort.signal);
		expect(f.streams.length).toBeGreaterThan(before);
		expect(f.journal.connection(f.receiver.id, deadline())).toMatchObject({
			generation: probe.connectionGeneration,
			active: 1,
			verified_at: expect.any(Number),
		});
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

test("a stale disconnect callback cannot deactivate a replacement connection", async () => {
	const f = setup();
	const callbacks: Array<(failure: DeliveryFailure) => void> = [];
	const engine = new ReceiverEngine({
		journal: f.journal,
		receiverId: f.receiver.id,
		fences: f.fences,
		client: f.client,
		signal: f.abort.signal,
		connect: async (_options, callback) => {
			callbacks.push(callback);
			return f.adapter;
		},
	});
	const run = engine.run();
	try {
		await f.adapter.waitForSubmit();
		const first = f.journal.connection(f.receiver.id, deadline())?.generation;
		callbacks[0]?.(new DeliveryFailure("Disconnected", "delivery_disconnected", "retry"));
		const expires = performance.now() + 5000;
		while (callbacks.length < 2 && performance.now() < expires) await Bun.sleep(20);
		expect(callbacks).toHaveLength(2);
		const current = f.journal.connection(f.receiver.id, deadline());
		expect(current?.generation).not.toBe(first);
		callbacks[0]?.(new DeliveryFailure("Late callback", "delivery_disconnected", "retry"));
		await wait(TICK_IDLE_MS + 100, f.abort.signal);
		expect(f.journal.connection(f.receiver.id, deadline())?.generation).toBe(current?.generation);
		expect(f.journal.connection(f.receiver.id, deadline())?.active).toBe(1);
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

for (const busy of [false, true]) {
	test(`terminal disconnect retains disposition and ingestion with busy cleanup ${busy}`, async () => {
		const f = setup();
		const deactivate = f.journal.deactivate.bind(f.journal);
		let remaining = busy ? 3 : 0;
		const cleanup = spyOn(f.journal, "deactivate").mockImplementation((...args) => {
			if (remaining-- > 0) throw new DeliveryFailure("Busy", "journal_busy", "retry");
			return deactivate(...args);
		});
		const run = f.engine.run();
		try {
			await f.adapter.waitForSubmit();
			f.callbacks[0]?.(new DeliveryFailure("Invalid protocol", "codex_protocol_error", "stop"));
			for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
			await wait(TICK_IDLE_MS * 5, f.abort.signal);
			expect(f.callbacks).toHaveLength(1);
			expect(f.journal.inbox(f.receiver.id, deadline())).toHaveLength(1);
			expect(f.journal.receiver(f.receiver.id, deadline()).failure).toMatchObject({
				code: "codex_protocol_error",
				subsystem: "push",
			});
			expect(f.journal.connection(f.receiver.id, deadline())?.active).toBe(0);
		} finally {
			f.abort.abort();
			await run;
			cleanup.mockRestore();
			f.client.close();
		}
	});
}

test("a reply lock postpones reservation while preserving the verified connection", async () => {
	const f = setup();
	enqueue(f.journal, f.receiver, f.fences);
	const offered = f.journal.reserve(
		{ receiverId: f.receiver.id, fences: f.fences, via: "hook" },
		Date.now() - REOFFER_MS - 1,
		deadline(),
	);
	if (!offered) throw new Error("No offer");
	const input = selector(f.receiver, offered.batchId);
	const reply = f.journal.acquireReply(input, Date.now(), deadline());
	const run = f.engine.run();
	try {
		const probe = await f.adapter.waitForSubmit();
		if (probe.kind !== "probe") throw new Error("No probe");
		f.journal.ack(
			{ ...selector(f.receiver, probe.batchId), connectionGeneration: probe.connectionGeneration },
			Date.now(),
			deadline(),
		);
		await wait(TICK_IDLE_MS * 2, f.abort.signal);
		expect(f.journal.receiver(f.receiver.id, deadline()).failure).toBeNull();
		expect(f.journal.connection(f.receiver.id, deadline())?.active).toBe(1);
		f.journal.releaseReply(f.receiver.id, offered.batchId, reply.owner, deadline());
		await wait(TICK_IDLE_MS * 2, f.abort.signal);
		expect(f.adapter.submitted.filter((p) => p.kind === "message")).toHaveLength(1);
		expect(f.callbacks).toHaveLength(1);
	} finally {
		f.abort.abort();
		await run;
		f.client.close();
	}
});

test("route changes wake ingestion during a long retry delay", async () => {
	const f = setup();
	f.adapter.available = false;
	const handshake = spyOn(f.client, "handshake").mockRejectedValue(
		new DeliveryFailure("Later", "delivery_unavailable", "retry", RETRY_MAX_MS),
	);
	const run = f.engine.run();
	try {
		await wait(TICK_IDLE_MS, f.abort.signal);
		const before = handshake.mock.calls.length;
		f.journal.claim(f.receiver.context_key, f.receiver.assignment_revision, chatId, deadline());
		await wait(TICK_IDLE_MS * 3, f.abort.signal);
		expect(handshake.mock.calls.length).toBeGreaterThan(before);
	} finally {
		f.abort.abort();
		await run;
		handshake.mockRestore();
		f.client.close();
	}
});

test("retry jitter is exponential, capped, and respects explicit retry times", () => {
	const random = spyOn(Math, "random").mockReturnValue(0);
	const failure = new DeliveryFailure("Retry", "delivery_unavailable", "retry");
	try {
		expect(retryDelay(failure, 0)).toBe(375);
		expect(retryDelay(failure, 1)).toBe(750);
		random.mockReturnValue(1);
		expect(retryDelay(failure, 1)).toBe(1250);
		expect(retryDelay(failure, 100)).toBe(RETRY_MAX_MS);
		expect(retryDelay(new DeliveryFailure("Now", "routes_changed", "retry", 0), 100)).toBe(0);
	} finally {
		random.mockRestore();
	}
});

test("ordinary supervision reads ownerState without separately reloading receiver rows", async () => {
	const f = setup();
	const run = f.engine.run();
	await f.adapter.waitForSubmit();
	const receiver = spyOn(f.journal, "receiver");
	const state = spyOn(f.journal, "ownerState");
	try {
		await wait(TICK_IDLE_MS * 2, f.abort.signal);
		expect(receiver).not.toHaveBeenCalled();
		expect(state.mock.calls.length).toBeGreaterThanOrEqual(2);
	} finally {
		receiver.mockRestore();
		state.mockRestore();
		f.abort.abort();
		await run;
		f.client.close();
	}
});

for (const stopped of [false, true]) {
	test(`worker restart after ${stopped ? "ingestion replaces a terminal push diagnostic" : "an unknown retryable push failure"}`, async () => {
		const { DeliveryDatabase } = await import("./database");
		const { Journal } = await import("./journal");
		const f = setup();
		f.journal.failure(
			f.receiver.id,
			f.fences,
			{
				code: stopped ? "codex_rejected" : "future_server_busy",
				message: "Push failed",
				subsystem: "push",
				endpointEpoch: f.receiver.endpoint_epoch,
				at: Date.now(),
			},
			stopped,
			deadline(),
		);
		if (stopped) {
			f.journal.failure(
				f.receiver.id,
				f.fences,
				{
					code: "delivery_unavailable",
					message: "Ingest retry",
					subsystem: "ingest",
					endpointEpoch: f.receiver.endpoint_epoch,
					at: Date.now(),
				},
				false,
				deadline(),
			);
			f.journal.record(f.receiver.id, f.fences, { type: "initialized" }, Date.now(), deadline());
			expect(f.journal.receiver(f.receiver.id, deadline()).failure).toBeNull();
		}
		f.journal.releaseEndpoint(f.receiver.endpoint_key, f.fences.owner, deadline());
		f.database.close();
		const db = DeliveryDatabase.open({ mode: "write", configDir: f.configDir });
		const journal = new Journal(db);
		const lock = journal.acquireWorker(f.receiver.id, Date.now(), deadline());
		let connections = 0;
		const engine = new ReceiverEngine({
			journal,
			receiverId: f.receiver.id,
			fences: { ...f.fences, owner: lock.owner },
			client: f.client,
			signal: f.abort.signal,
			connect: async () => {
				connections++;
				return new ControlledAdapter(journal);
			},
		});
		const run = engine.run();
		try {
			await Bun.sleep(TICK_IDLE_MS * 2);
			expect(connections).toBe(stopped ? 0 : 1);
			expect(journal.receiver(f.receiver.id, deadline()).push_stopped_epoch).toBe(
				stopped ? f.receiver.endpoint_epoch : null,
			);
		} finally {
			f.abort.abort();
			await run;
			f.client.close();
			journal.releaseEndpoint(f.receiver.endpoint_key, lock.owner, deadline());
			db.close();
		}
	});
}
