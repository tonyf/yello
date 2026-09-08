import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent, DeliveryStreamRequest } from "@yellobook/server/delivery-protocol";
import { codexContext } from "@/lib/session-context";
import { SessionStore } from "@/lib/session-store";
import { MAX_OFFERS, QUEUE_LIMIT, REOFFER_MS, TICK_BUSY_MS, TICK_IDLE_MS } from "./constants";
import { DeliveryDatabase } from "./database";
import { ReceiverEngine, runReceiver, wait } from "./engine";
import { DeliveryFailure, transportFailure } from "./errors";
import type { ReceiverStore } from "./receiver-store";
import type { DeliveryClient, NativeAdapter, NativeEvent, Offer, Queued } from "./types";

const identityId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";
const peerId = "10000000-0000-4000-8000-000000000002";
const chatId = "30000000-0000-4000-8000-000000000001";
const generation = "2026-09-07T00:00:00.000Z";
const serverUrl = "https://yello.test";
const START = 1_000_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function batch(index: number): DeliveryBatch {
	const start = String(index);
	const end = String(index + 1);
	return {
		source: { chatId, generation },
		start,
		end,
		tail: end,
		messages: [
			{ position: start, messageId: `m${index}`, fromAgentId: peerId, toAgentId: identityId, createdAt: generation },
		],
	};
}

/** A push-driven stream: `next()` blocks until an event is pushed, the stream is ended, or it is failed. */
function fakeStream() {
	const queue: DeliveryStreamEvent[] = [];
	let wake: (() => void) | undefined;
	let ended = false;
	let failure: unknown;
	const notify = () => {
		wake?.();
		wake = undefined;
	};
	async function* events(): AsyncGenerator<DeliveryStreamEvent> {
		while (true) {
			if (failure !== undefined) throw failure;
			if (queue.length) {
				const event = queue.shift();
				if (event) yield event;
				continue;
			}
			if (ended) return;
			await new Promise<void>((resolve) => {
				wake = resolve;
			});
		}
	}
	return {
		events,
		push(event: DeliveryStreamEvent) {
			queue.push(event);
			notify();
		},
		end() {
			ended = true;
			notify();
		},
		fail(error: unknown) {
			failure = error;
			notify();
		},
	};
}

function fixture(options: { batches?: number } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "yello-engine-"));
	const previousConfig = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = dir;
	cleanups.push(() => {
		if (previousConfig === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = previousConfig;
		rmSync(dir, { recursive: true, force: true });
	});
	const sessions = new SessionStore(DeliveryDatabase.open(join(dir, "receivers.sqlite")));
	cleanups.push(() => sessions.close());
	const { assignment, initialization } = sessions.select({
		context: codexContext("thread-a"),
		serverUrl,
		identityId,
		runtimeId,
		handle: "owner/agent",
		endpoint: { harness: "codex", threadId: "thread-a", socketPath: join(dir, "control.sock") },
	});
	const store = sessions.receivers;
	const id = assignment.receiverId;
	if (!id || !initialization) throw new Error("Expected an initializing receiver");
	let time = START;
	const now = () => time;
	const record = (event: DeliveryStreamEvent, owner = initialization.owner) =>
		store.recordStreamEvent(id, owner, event, now());
	record({ type: "hello", identityId, runtimeId });
	record({ type: "source", source: { chatId, generation, position: "0" } });
	record({ type: "initialized" });
	for (let index = 0; index < (options.batches ?? 1); index++) record({ type: "batch", batch: batch(index) });
	initialization.release();
	const lock = store.acquire(id);
	cleanups.push(() => lock.release());

	let stream = fakeStream();
	const calls = { check: 0, subscribe: 0, submit: 0, clientClose: 0 };
	const requests: DeliveryStreamRequest[] = [];
	const submitted: NativeEvent[] = [];
	let checkImpl: () => Promise<void> = async () => {};
	let submitImpl: (event: NativeEvent) => Promise<Offer> = async () => ({ via: "codex", at: now(), turnId: "turn" });
	let failedImpl: (offer: Offer) => boolean = () => false;
	let readyImpl: () => Promise<boolean> = async () => true;
	const client: DeliveryClient = {
		check: () => {
			calls.check++;
			return checkImpl();
		},
		subscribe: (request) => {
			calls.subscribe++;
			requests.push(request);
			return stream.events();
		},
		close: () => {
			calls.clientClose++;
		},
	};
	const adapter: NativeAdapter & { connectionGeneration?: string } = {
		connectionGeneration: "gen-1",
		ready: () => readyImpl(),
		submit: (event) => {
			calls.submit++;
			submitted.push(event);
			return submitImpl(event);
		},
		failed: (offer) => failedImpl(offer),
		close: async () => {},
	};
	const engine = new ReceiverEngine(store, id, lock.owner, client, adapter, now, () => 0.5);
	cleanups.push(() => engine.close());
	return {
		dir,
		sessions,
		store,
		id,
		lock,
		engine,
		client,
		adapter,
		calls,
		requests,
		submitted,
		now,
		advance: (ms: number) => {
			time += ms;
		},
		get stream() {
			return stream;
		},
		resetStream() {
			stream = fakeStream();
			return stream;
		},
		onCheck: (impl: () => Promise<void>) => {
			checkImpl = impl;
		},
		onSubmit: (impl: (event: NativeEvent) => Promise<Offer>) => {
			submitImpl = impl;
		},
		onFailed: (impl: (offer: Offer) => boolean) => {
			failedImpl = impl;
		},
		onReady: (impl: () => Promise<boolean>) => {
			readyImpl = impl;
		},
		head: () => store.head(id),
		status: () => store.get(id).status,
		/** Tick with a fresh heartbeat queued so the bounded stream read returns immediately. */
		async tickLive() {
			stream.push({ type: "heartbeat" });
			return engine.tick();
		},
	};
}

function offered(head: Queued | null) {
	if (!head || head.phase !== "offered") throw new Error("Expected an offered head");
	return head;
}

/** Bring a fixture through the probe handshake so the batch is the offered head. */
async function acknowledgeProbe(f: ReturnType<typeof fixture>) {
	await f.tickLive();
	const probe = offered(f.head());
	if (probe.kind !== "probe") throw new Error("Expected the probe to be offered first");
	expect(f.store.acknowledge(f.id, probe.id, f.now())).toBe(true);
	return probe;
}

describe("connect and offer", () => {
	test("first tick handshakes once, records the connection, and offers the readiness probe", async () => {
		const f = fixture();
		const delay = await f.tickLive();
		expect(delay).toBe(TICK_BUSY_MS);
		expect(f.calls.check).toBe(1);
		expect(f.calls.subscribe).toBe(1);
		expect(f.requests[0]).toEqual({
			start: "resume",
			checkpoints: [{ chatId, generation, position: "1" }],
		});
		expect(f.store.connection(f.id)).toMatchObject({ generation: "gen-1", active: true, connectedAt: START });
		const head = offered(f.head());
		expect(head.kind).toBe("probe");
		expect(head.offers).toBe(1);
		expect(head.offer).toMatchObject({ via: "codex", turnId: "turn" });
		expect(f.status().state).toBe("verifying");
		expect(f.submitted[0]).toMatchObject({ kind: "probe", connectionGeneration: "gen-1" });
	});

	test("acknowledging the probe verifies the connection and the batch is offered next", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		expect(f.store.connection(f.id)?.verifiedAt).toBe(START);
		await f.tickLive();
		const head = offered(f.head());
		expect(head.kind).toBe("messages");
		expect(head.offers).toBe(1);
		expect(head.offeredAt).toBe(START);
		expect(f.status().state).toBe("awaiting_receipt");
		expect(f.calls.submit).toBe(2);
		expect(f.store.acknowledge(f.id, head.id, f.now())).toBe(true);
		expect(f.head()).toBeNull();
		expect(f.store.depth(f.id)).toBe(0);
	});

	test("does not connect or offer before initial discovery completes", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yello-engine-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const sessions = new SessionStore(DeliveryDatabase.open(join(dir, "receivers.sqlite")));
		cleanups.push(() => sessions.close());
		const { assignment, initialization } = sessions.select({
			context: codexContext("thread-b"),
			serverUrl,
			identityId,
			runtimeId,
			handle: "owner/agent",
			endpoint: { harness: "codex", threadId: "thread-b", socketPath: join(dir, "control.sock") },
		});
		const id = assignment.receiverId;
		if (!id || !initialization) throw new Error("Expected an initializing receiver");
		initialization.release();
		const lock = sessions.receivers.acquire(id);
		cleanups.push(() => lock.release());
		const stream = fakeStream();
		let checks = 0;
		const client: DeliveryClient = {
			check: async () => {
				checks++;
			},
			subscribe: () => stream.events(),
			close: () => {},
		};
		const adapter: NativeAdapter = {
			connectionGeneration: "gen-1",
			ready: async () => true,
			submit: async () => {
				throw new Error("must not submit");
			},
			failed: () => false,
			close: async () => {},
		};
		const engine = new ReceiverEngine(sessions.receivers, id, lock.owner, client, adapter, () => START);
		cleanups.push(() => engine.close());
		stream.push({ type: "hello", identityId, runtimeId });
		expect(await engine.tick()).toBe(0);
		expect(sessions.receivers.get(id).scanAt).toBe(START);
		stream.push({ type: "source", source: { chatId, generation, position: "4" } });
		expect(await engine.tick()).toBe(0);
		expect(sessions.receivers.checkpoints(id)).toEqual([{ chatId, generation, position: "4" }]);
		expect(await engine.tick()).toBe(TICK_BUSY_MS);
		expect(checks).toBe(0);
		expect(sessions.receivers.get(id).initialDone).toBe(false);
		stream.push({ type: "initialized" });
		await engine.tick();
		expect(sessions.receivers.get(id).initialDone).toBe(true);
		expect(checks).toBe(1);
	});

	test("the stream read is bounded so a quiet stream never blocks native work", async () => {
		const f = fixture();
		const started = Date.now();
		const delay = await f.engine.tick();
		expect(Date.now() - started).toBeLessThan(TICK_IDLE_MS);
		expect(delay).toBe(TICK_BUSY_MS);
		expect(f.calls.check).toBe(1);
		expect(offered(f.head()).kind).toBe("probe");
	});

	test("waits for the native session without a connection generation and performs no handshake", async () => {
		const f = fixture();
		f.adapter.connectionGeneration = undefined;
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.calls.check).toBe(0);
		expect(f.calls.submit).toBe(0);
		expect(f.status().state).toBe("connecting");
		expect(f.head()?.phase).toBe("queued");
		f.adapter.connectionGeneration = "gen-1";
		await f.tickLive();
		expect(f.calls.check).toBe(1);
		expect(offered(f.head()).kind).toBe("probe");
	});

	test("waits for the session when the adapter is not ready to accept an offer", async () => {
		const f = fixture();
		f.onReady(async () => false);
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.calls.submit).toBe(0);
		expect(f.status().state).toBe("waiting_for_session");
		expect(f.head()?.phase).toBe("queued");
	});
});

describe("handshake cadence", () => {
	test("check() runs exactly once per native connection, not per tick and not while awaiting receipt", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		expect(offered(f.head()).kind).toBe("messages");
		expect(f.calls.check).toBe(1);
		for (let index = 0; index < 25; index++) {
			f.advance(1000);
			expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		}
		expect(f.calls.check).toBe(1);
		expect(f.calls.submit).toBe(2);
		expect(f.status().state).toBe("awaiting_receipt");
	});

	test("a new connection generation handshakes again and replaces the probe", async () => {
		const f = fixture();
		const first = await acknowledgeProbe(f);
		await f.tickLive();
		expect(f.calls.check).toBe(1);
		f.adapter.connectionGeneration = "gen-2";
		await f.tickLive();
		expect(f.calls.check).toBe(2);
		expect(f.store.connection(f.id)).toMatchObject({ generation: "gen-2", active: true });
		expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
		// The offered batch stays the head; a fresh probe for the new generation waits behind it.
		const head = offered(f.head());
		expect(head.kind).toBe("messages");
		expect(f.store.acknowledge(f.id, head.id, f.now())).toBe(true);
		await f.tickLive();
		const probe = offered(f.head());
		if (probe.kind !== "probe") throw new Error("Expected a probe for the new connection");
		expect(probe.connectionGeneration).toBe("gen-2");
		expect(probe.id).not.toBe(first.id);
	});

	test("keeps reading the stream into the queue while the head awaits receipt", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		expect(f.store.depth(f.id)).toBe(1);
		f.stream.push({ type: "batch", batch: batch(1) });
		await f.engine.tick();
		f.stream.push({ type: "batch", batch: batch(2) });
		await f.engine.tick();
		expect(f.store.depth(f.id)).toBe(3);
		expect(f.store.checkpoints(f.id)).toEqual([{ chatId, generation, position: "3" }]);
		expect(f.calls.submit).toBe(2);
		expect(f.status().state).toBe("awaiting_receipt");
	});

	test("stops collecting at the queue limit", async () => {
		const f = fixture({ batches: QUEUE_LIMIT });
		expect(f.store.depth(f.id)).toBe(QUEUE_LIMIT);
		f.stream.push({ type: "batch", batch: batch(QUEUE_LIMIT) });
		await f.engine.tick();
		await f.engine.tick();
		expect(f.calls.subscribe).toBe(0);
		expect(f.store.depth(f.id)).toBe(QUEUE_LIMIT + 1); // the probe joins the queue; no batch was read
		expect(f.store.checkpoints(f.id)).toEqual([{ chatId, generation, position: String(QUEUE_LIMIT) }]);
		expect(offered(f.head()).kind).toBe("probe");
	});
});

describe("re-offer and receipt", () => {
	test("re-offers the head after REOFFER_MS and reports receipt_overdue after MAX_OFFERS", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		const batchId = offered(f.head()).id;
		f.advance(REOFFER_MS - 1);
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(offered(f.head()).offers).toBe(1);
		f.advance(1);
		expect(await f.tickLive()).toBe(0);
		expect(f.head()).toMatchObject({ id: batchId, phase: "queued", offers: 1 });
		expect(await f.tickLive()).toBe(TICK_BUSY_MS);
		expect(f.head()).toMatchObject({ id: batchId, phase: "offered", offers: 2, offeredAt: START + REOFFER_MS });
		f.advance(REOFFER_MS);
		await f.tickLive();
		await f.tickLive();
		expect(offered(f.head()).offers).toBe(MAX_OFFERS);
		expect(f.status().state).toBe("awaiting_receipt");
		f.advance(REOFFER_MS);
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.status()).toMatchObject({ state: "needs_attention", code: "receipt_overdue" });
		expect(f.status().message).toContain(batchId);
		expect(f.head()).toMatchObject({ id: batchId, phase: "offered", offers: MAX_OFFERS });
		await f.tickLive();
		expect(f.calls.submit).toBe(1 + MAX_OFFERS);
		expect(f.store.get(f.id).enabled).toBe(true);
	});

	test("an overdue receiver recovers once a person acknowledges the batch", async () => {
		const f = fixture({ batches: 2 });
		await acknowledgeProbe(f);
		await f.tickLive();
		for (let offer = 1; offer < MAX_OFFERS; offer++) {
			f.advance(REOFFER_MS);
			await f.tickLive();
			await f.tickLive();
		}
		f.advance(REOFFER_MS);
		await f.tickLive();
		const stuck = offered(f.head());
		expect(f.status().code).toBe("receipt_overdue");
		expect(f.store.acknowledge(f.id, stuck.id, f.now())).toBe(true);
		await f.tickLive();
		const next = offered(f.head());
		expect(next.id).not.toBe(stuck.id);
		expect(next.offers).toBe(1);
		expect(f.status().state).toBe("awaiting_receipt");
	});

	test("native evidence that the offer was lost requeues the head immediately", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		const before = offered(f.head());
		f.onFailed((offer) => offer.turnId === "turn");
		f.advance(5_000);
		expect(await f.tickLive()).toBe(0);
		expect(f.head()).toMatchObject({ id: before.id, phase: "queued", offers: 1 });
		f.onFailed(() => false);
		await f.tickLive();
		expect(f.head()).toMatchObject({ id: before.id, phase: "offered", offers: 2, offeredAt: START + 5_000 });
		expect(f.calls.submit).toBe(3);
	});

	test("evidence of loss after MAX_OFFERS is still honored within the window", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		for (let offer = 1; offer < MAX_OFFERS; offer++) {
			f.advance(REOFFER_MS);
			await f.tickLive();
			await f.tickLive();
		}
		expect(offered(f.head()).offers).toBe(MAX_OFFERS);
		f.onFailed(() => true);
		expect(await f.tickLive()).toBe(0);
		expect(f.head()?.phase).toBe("queued");
		expect(f.status().code).not.toBe("receipt_overdue");
	});
});

describe("failures", () => {
	test("a retryable DeliveryFailure backs off with retryAt and keeps the receiver enabled", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		f.onSubmit(async () => {
			throw new DeliveryFailure("Overloaded", "codex_overloaded", "retry");
		});
		expect(await f.tickLive()).toBe(500);
		expect(f.status()).toMatchObject({
			state: "retrying",
			code: "codex_overloaded",
			message: "Overloaded",
			retryAt: START + 500,
		});
		expect(f.store.get(f.id).enabled).toBe(true);
		expect(f.head()?.phase).toBe("queued");
		expect(f.calls.clientClose).toBe(1);
		// Before retryAt nothing happens and the delay is the remaining wait.
		f.advance(200);
		expect(await f.engine.tick()).toBe(300);
		expect(f.calls.submit).toBe(2);
		// A second consecutive failure doubles the base delay.
		f.advance(300);
		expect(await f.tickLive()).toBe(1000);
		expect(f.status().retryAt).toBe(START + 500 + 1000);
		// Success clears the retry status; the reconnected push path is probed again before the batch.
		f.onSubmit(async () => ({ via: "codex", at: f.now(), turnId: "turn-2" }));
		f.advance(1000);
		await f.tickLive();
		expect(f.status()).toEqual({ state: "verifying" });
		const probe = offered(f.head());
		expect(probe.kind).toBe("probe");
		expect(probe.offer.turnId).toBe("turn-2");
		expect(f.store.acknowledge(f.id, probe.id, f.now())).toBe(true);
		await f.tickLive();
		expect(f.status()).toEqual({ state: "awaiting_receipt" });
		expect(offered(f.head()).kind).toBe("messages");
		// The attempt counter was reset by the success: a new failure starts from the base delay again.
		f.onSubmit(async () => {
			throw new DeliveryFailure("Overloaded", "codex_overloaded", "retry");
		});
		f.store.requeue(f.id, offered(f.head()).id);
		expect(await f.tickLive()).toBe(500);
	});

	test("a retryable failure honors the failure's minimum retry delay", async () => {
		const f = fixture();
		f.onCheck(async () => {
			throw new DeliveryFailure("Slow down", "rate_limited", "retry", 7_000);
		});
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.status()).toMatchObject({ state: "retrying", code: "rate_limited", retryAt: START + 7_000 });
	});

	test("non-transport retries disconnect the push path so the next attempt handshakes again", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		expect(f.calls.check).toBe(1);
		f.onSubmit(async () => {
			throw new DeliveryFailure("Overloaded", "codex_overloaded", "retry");
		});
		await f.tickLive();
		expect(f.store.connection(f.id)?.active).toBe(false);
		f.onSubmit(async () => ({ via: "codex", at: f.now(), turnId: "turn" }));
		f.advance(500);
		await f.tickLive();
		expect(f.calls.check).toBe(2);
		expect(f.store.connection(f.id)).toMatchObject({ generation: "gen-1", active: true });
		expect(offered(f.head()).kind).toBe("probe");
	});

	test("a dropped stream retries without disconnecting the native session", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		f.stream.end();
		await f.engine.tick();
		expect(f.status()).toMatchObject({ state: "retrying", code: "delivery_disconnected" });
		expect(f.status().message).toContain("stream ended");
		expect(f.store.connection(f.id)?.active).toBe(true);
		expect(f.calls.clientClose).toBe(1);
		f.resetStream();
		f.advance(500);
		await f.tickLive();
		expect(f.calls.subscribe).toBe(2);
		expect(f.calls.check).toBe(1);
		expect(f.status().state).toBe("awaiting_receipt");
	});

	test("a stream error surfaces through the tick with its own disposition", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		f.stream.fail(transportFailure("Heartbeat timeout", "request_timeout"));
		await f.engine.tick();
		expect(f.status()).toMatchObject({ state: "retrying", code: "request_timeout" });
		expect(f.store.connection(f.id)?.active).toBe(true);
		expect(f.store.get(f.id).enabled).toBe(true);
	});

	test("a stop DeliveryFailure disables the receiver with needs_attention", async () => {
		const f = fixture();
		f.onCheck(async () => {
			throw new DeliveryFailure("Credentials revoked", "receiver_unauthorized", "stop");
		});
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.store.get(f.id).enabled).toBe(false);
		expect(f.status()).toEqual({
			state: "needs_attention",
			code: "receiver_unauthorized",
			message: "Credentials revoked",
		});
		expect(f.calls.submit).toBe(0);
		expect(f.head()?.phase).toBe("queued");
		// The disabled receiver does no more work even though this process still owns the lock.
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.calls.check).toBe(1);
	});

	test("an unclassified error such as a TypeError stops the receiver instead of retrying", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		f.onSubmit(async () => {
			throw new TypeError("socket lost after write");
		});
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.store.get(f.id).enabled).toBe(false);
		expect(f.status()).toEqual({
			state: "needs_attention",
			code: "delivery_failed",
			message: "socket lost after write",
		});
		expect(f.store.connection(f.id)?.active).toBe(false);
		expect(f.head()?.phase).toBe("queued");
	});

	test("a batch that violates the receiver's checkpoint stops the receiver", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		f.stream.push({ type: "batch", batch: batch(7) });
		await f.engine.tick();
		expect(f.store.get(f.id).enabled).toBe(false);
		expect(f.status()).toMatchObject({ state: "needs_attention", code: "delivery_protocol_error" });
		expect(f.store.checkpoints(f.id)).toEqual([{ chatId, generation, position: "1" }]);
	});
});

describe("ownership", () => {
	test("losing the worker lock between ticks goes idle without throwing or touching status", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		const before = f.status();
		f.lock.release();
		const other = f.store.acquire(f.id);
		try {
			expect(await f.engine.tick()).toBe(TICK_IDLE_MS);
			expect(f.calls.submit).toBe(1);
			expect(f.status()).toEqual(before);
			expect(f.store.get(f.id).enabled).toBe(true);
			expect(f.head()?.phase).toBe("queued");
		} finally {
			other.release();
			f.lock = f.store.acquire(f.id);
		}
	});

	test("losing the worker lock during a tick stops work without touching the receiver's status", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		const before = f.status();
		let other: ReturnType<ReceiverStore["acquire"]> | undefined;
		f.onReady(async () => {
			if (!other) {
				f.lock.release();
				other = f.store.acquire(f.id);
			}
			return true;
		});
		try {
			expect(await f.engine.tick()).toBe(TICK_IDLE_MS);
			expect(f.calls.submit).toBe(1);
			expect(f.calls.clientClose).toBe(1);
			expect(f.status()).toEqual(before);
			expect(f.store.get(f.id).enabled).toBe(true);
			expect(f.head()?.phase).toBe("queued");
		} finally {
			other?.release();
			f.lock = f.store.acquire(f.id);
		}
	});

	test("ownership lost while the adapter is submitting does not record the offer", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		let other: ReturnType<ReceiverStore["acquire"]> | undefined;
		f.onSubmit(async () => {
			f.lock.release();
			other = f.store.acquire(f.id);
			return { via: "codex", at: f.now(), turnId: "turn" };
		});
		try {
			expect(await f.tickLive()).toBe(TICK_IDLE_MS);
			expect(f.head()?.phase).toBe("queued");
			expect(f.status().state).not.toBe("awaiting_receipt");
		} finally {
			other?.release();
			f.lock = f.store.acquire(f.id);
		}
	});

	test("an identity switch disables the receiver and the engine goes idle", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		const switching = f.sessions.select({
			context: codexContext("thread-a"),
			serverUrl,
			identityId: "10000000-0000-4000-8000-000000000009",
			runtimeId,
			handle: "owner/other",
			endpoint: { harness: "codex", threadId: "thread-a", socketPath: join(f.dir, "control.sock") },
		});
		expect(switching.assignment.state).toBe("switching");
		expect(f.store.get(f.id).enabled).toBe(false);
		expect(await f.tickLive()).toBe(TICK_IDLE_MS);
		expect(f.calls.submit).toBe(1);
		expect(f.status().state).toBe("switching");
	});

	test("an offered head fences an identity switch", async () => {
		const f = fixture();
		await acknowledgeProbe(f);
		await f.tickLive();
		expect(offered(f.head()).kind).toBe("messages");
		expect(() =>
			f.sessions.select({
				context: codexContext("thread-a"),
				serverUrl,
				identityId: "10000000-0000-4000-8000-000000000009",
				runtimeId,
				handle: "owner/other",
				endpoint: { harness: "codex", threadId: "thread-a", socketPath: join(f.dir, "control.sock") },
			}),
		).toThrow("Acknowledge or resolve the offered batch");
		expect(f.store.get(f.id).enabled).toBe(true);
	});
});

describe("chat routing", () => {
	test("a route change mid-stream raises routes_changed, retries without disconnecting, and resubscribes with the current checkpoints", async () => {
		const f = fixture();
		const chatB = "30000000-0000-4000-8000-000000000002";
		await acknowledgeProbe(f);
		// The stream discovers a second chat after the handshake; the default receiver takes it.
		f.stream.push({ type: "source", source: { chatId: chatB, generation, position: "0" } });
		await f.engine.tick();
		expect(f.store.checkpoints(f.id)).toEqual([
			{ chatId, generation, position: "1" },
			{ chatId: chatB, generation, position: "0" },
		]);
		expect(offered(f.head()).kind).toBe("messages");
		expect(f.calls.subscribe).toBe(1);

		// Another thread selects the same identity and claims chat B while this engine's stream is live.
		const child = f.sessions.select({
			context: codexContext("thread-b"),
			serverUrl,
			identityId,
			runtimeId,
			handle: "owner/agent",
			endpoint: { harness: "codex", threadId: "thread-b", socketPath: join(f.dir, "control.sock") },
		});
		const childId = child.assignment.receiverId;
		if (!childId) throw new Error("Expected a receiver for the second thread");
		child.initialization?.release();
		expect(f.store.routeChat(childId, chatB, childId)).toEqual({
			chatId: chatB,
			from: f.id,
			to: childId,
			movedBatches: 0,
		});

		// The next event recorded under the old route revision tears the stream down for a resubscribe.
		expect(await f.tickLive()).toBe(500);
		expect(f.status()).toMatchObject({
			state: "retrying",
			code: "routes_changed",
			message: "Chat routes changed; resubscribing with the current checkpoints.",
			retryAt: START + 500,
		});
		expect(f.store.get(f.id).enabled).toBe(true);
		expect(f.store.connection(f.id)).toMatchObject({ generation: "gen-1", active: true, verifiedAt: START });
		expect(f.calls.clientClose).toBe(1);
		expect(f.calls.subscribe).toBe(1);
		expect(f.head()).toMatchObject({ kind: "messages", phase: "offered" });

		// Before retryAt the engine waits; afterwards it subscribes again with chat B gone and no new handshake.
		f.advance(200);
		expect(await f.engine.tick()).toBe(300);
		expect(f.calls.subscribe).toBe(1);
		f.advance(300);
		f.resetStream();
		await f.tickLive();
		expect(f.calls.subscribe).toBe(2);
		expect(f.requests[1]).toEqual({ start: "resume", checkpoints: [{ chatId, generation, position: "1" }] });
		expect(f.calls.check).toBe(1);
		expect(f.status().state).toBe("awaiting_receipt");
		expect(f.store.checkpoints(childId)).toEqual([{ chatId: chatB, generation, position: "0" }]);

		// The new subscription carries the new route revision: chat B batches are skipped, chat A continues.
		f.stream.push({
			type: "batch",
			batch: { ...batch(0), source: { chatId: chatB, generation }, messages: [] },
		});
		await f.engine.tick();
		f.stream.push({ type: "batch", batch: batch(1) });
		await f.engine.tick();
		expect(f.status().state).toBe("awaiting_receipt");
		expect(f.store.checkpoints(f.id)).toEqual([{ chatId, generation, position: "2" }]);
		expect(f.store.depth(f.id)).toBe(2);
	});
});

describe("runReceiver and wait", () => {
	function stubEngine(tick: () => Promise<number>) {
		const closes = { count: 0 };
		const engine = {
			tick,
			close: () => {
				closes.count++;
			},
		} as unknown as ReceiverEngine;
		return { engine, closes };
	}

	test("loops until the receiver is disabled and closes the engine", async () => {
		let ticks = 0;
		const { engine, closes } = stubEngine(async () => {
			ticks++;
			return 0;
		});
		await runReceiver(engine, () => ticks < 5, new AbortController().signal);
		expect(ticks).toBe(5);
		expect(closes.count).toBe(1);
	});

	test("aborting cancels the current wait and closes the engine", async () => {
		const abort = new AbortController();
		let ticks = 0;
		const { engine, closes } = stubEngine(async () => {
			ticks++;
			return TICK_IDLE_MS;
		});
		const started = Date.now();
		const run = runReceiver(engine, () => true, abort.signal);
		setTimeout(() => abort.abort(), 20);
		await run;
		expect(Date.now() - started).toBeLessThan(TICK_IDLE_MS);
		expect(ticks).toBe(1);
		expect(closes.count).toBe(1);
	});

	test("an already aborted signal runs no tick", async () => {
		const abort = new AbortController();
		abort.abort();
		let ticks = 0;
		const { engine, closes } = stubEngine(async () => {
			ticks++;
			return 0;
		});
		await runReceiver(engine, () => true, abort.signal);
		expect(ticks).toBe(0);
		expect(closes.count).toBe(1);
	});

	test("a tick that throws still closes the engine", async () => {
		const { engine, closes } = stubEngine(async () => {
			throw new Error("boom");
		});
		await expect(runReceiver(engine, () => true, new AbortController().signal)).rejects.toThrow("boom");
		expect(closes.count).toBe(1);
	});

	test("wait resolves after the delay, on abort, and immediately for an aborted signal", async () => {
		const started = Date.now();
		await wait(15, new AbortController().signal);
		expect(Date.now() - started).toBeGreaterThanOrEqual(10);
		const abort = new AbortController();
		const pending = wait(10_000, abort.signal);
		abort.abort();
		await pending;
		expect(Date.now() - started).toBeLessThan(1_000);
		const done = new AbortController();
		done.abort();
		await wait(10_000, done.signal);
		expect(Date.now() - started).toBeLessThan(1_000);
	});
});
