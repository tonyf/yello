import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryCursor } from "@yellobook/server/delivery-protocol";
import { codexContext } from "../session-context";
import { SessionStore } from "../session-store";
import { ReceiverEngine, runReceiver } from "./engine";
import { DeliveryFailure } from "./errors";
import { ReceiverStore } from "./store";
import type { DeliveryClient, NativeAdapter, Receiver, Recovery } from "./types";

const directories: string[] = [];
const stores: ReceiverStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
	for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const identityId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";
const peerId = "10000000-0000-4000-8000-000000000002";
const source: DeliveryCursor = {
	chatId: "30000000-0000-4000-8000-000000000001",
	generation: "2026-09-07T00:00:00.000Z",
	position: "0",
};
function receiver(store: ReceiverStore, threadId = "thread-a"): Receiver {
	const assignment = new SessionStore(store).select({
		context: codexContext(threadId),
		serverUrl: "https://yello.test",
		runtimeId,
		identityId,
		handle: "owner/agent",
		endpoint: { harness: "codex", threadId, socketPath: "/tmp/control.sock" },
	});
	if (!assignment.receiverId) throw new Error("Expected assigned receiver");
	return store.get(assignment.receiverId).receiver;
}
function batch(start = "0", end = "1"): DeliveryBatch {
	return {
		source: { chatId: source.chatId, generation: source.generation },
		start,
		end,
		tail: end,
		messages: [
			{ position: start, messageId: "m1", fromAgentId: peerId, toAgentId: identityId, createdAt: source.generation },
		],
	};
}
function storage() {
	const dir = mkdtempSync(join(tmpdir(), "yello-receiver-test-"));
	directories.push(dir);
	const path = join(dir, "receivers.sqlite");
	const store = new ReceiverStore(path);
	stores.push(store);
	return { store, path };
}
function position(store: ReceiverStore, id: string, chatId = source.chatId) {
	return store.db
		.query<{ position: string }, [string, string]>("SELECT position FROM source WHERE receiver_id=? AND chat_id=?")
		.get(id, chatId)?.position;
}
function fixture() {
	const { store, path } = storage();
	const config = receiver(store);
	store.streamSource(config.id, source);
	store.initialized(config.id, 10_000);
	store.connected(config.id, "connection", 10_000);
	store.ensureProbe(config.id, 10_000);
	const probe = store.pending(config.id);
	if (!probe) throw new Error("Expected probe");
	store.transition(config.id, probe.id, "submitting", undefined, 10_000);
	store.acknowledge(config.id, probe.id, 10_000);
	store.enqueue(config.id, [batch()], 10_000);
	const lease = store.acquire(config.id);
	let time = 10_000;
	let submitted = 0;
	let recovery: Recovery = { status: "accepted", receipt: { harness: "codex", turnId: "turn-1" } };
	const client: DeliveryClient = {
		check: async () => {},
		subscribe: async function* () {
			yield { type: "initialized" };
		},
		close: () => {},
	};
	const adapter: NativeAdapter = {
		connectionGeneration: "connection",
		ready: async () => true,
		submit: async () => {
			submitted++;
			return { harness: "codex", turnId: "turn-1" };
		},
		reconcile: async () => recovery,
		close: async () => {},
	};
	const engine = new ReceiverEngine(
		store,
		config.id,
		lease.owner,
		client,
		adapter,
		() => time,
		() => 0.5,
	);
	return {
		store,
		path,
		config,
		adapter,
		client,
		engine,
		lease,
		submitted: () => submitted,
		advance: (ms: number) => {
			time += ms;
		},
		recover: (value: Recovery) => {
			recovery = value;
		},
	};
}

describe("receiver journal and dispatch invariants", () => {
	test("sessions sharing a runtime have independent acknowledgements", () => {
		const { store } = storage();
		const a = receiver(store);
		const b = receiver(store, "thread-b");
		for (const config of [a, b]) {
			store.streamSource(config.id, source);
			store.initialized(config.id, 10_000);
			store.enqueue(config.id, [batch()], 10_000);
		}
		const pending = store.pending(a.id);
		expect(pending).not.toBeNull();
		if (!pending) return;
		store.transition(a.id, pending.id, "submitting");
		store.acknowledge(a.id, pending.id);
		expect(position(store, a.id)).toBe("1");
		expect(position(store, b.id)).toBe("0");
		expect((store.pending(b.id) as import("./types").Envelope)?.batch.messages).toHaveLength(1);
		expect(store.acknowledge(a.id, pending.id)).toBe(false);
		expect(() => store.acknowledge(b.id, pending.id)).toThrow("this receiver");
	});
	test("persists an initialization baseline before completion and preserves it on reconnect", () => {
		const { store } = storage();
		const config = receiver(store);
		store.streamSource(config.id, { ...source, position: "10" });
		expect(store.get(config.id).initialDone).toBe(false);
		expect(store.checkpoints(config.id)).toEqual([{ ...source, position: "10" }]);
		store.streamSource(config.id, { ...source, position: "20" });
		store.initialized(config.id, 10_000);
		expect(position(store, config.id)).toBe("10");
	});
	test("an interrupted empty discovery resumes from zero for chats created during the disconnect", () => {
		const { store } = storage();
		const config = receiver(store);
		expect(store.subscriptionRequest(config.id)).toEqual({ start: "tail", checkpoints: [] });
		store.streamOpened(config.id, 10_000);
		expect(store.get(config.id).initialDone).toBe(false);
		expect(store.subscriptionRequest(config.id)).toEqual({ start: "resume", checkpoints: [] });
	});
	test("rejects a changed generation without overwriting its checkpoint", () => {
		const { store } = storage();
		const config = receiver(store);
		store.streamSource(config.id, source);
		expect(() => store.streamSource(config.id, { ...source, generation: "2026-09-08T00:00:00.000Z" })).toThrow(
			"recreated",
		);
		expect(position(store, config.id)).toBe("0");
	});
	test("bounds the durable queue", () => {
		const { store } = storage();
		const config = receiver(store);
		const sources = Array.from({ length: 9 }, () => ({ ...source, chatId: crypto.randomUUID() }));
		for (const item of sources) store.streamSource(config.id, item);
		expect(() =>
			store.enqueue(
				config.id,
				sources.map((item) => ({ ...batch(), source: item })),
				10_000,
			),
		).toThrow("Too many");
		expect(store.pending(config.id)).toBeNull();
	});
	test("rejects the wrong recipient without consuming a range", () => {
		const { store } = storage();
		const config = receiver(store);
		store.streamSource(config.id, source);
		store.initialized(config.id, 10_000);
		const invalid = batch();
		const message = invalid.messages[0];
		if (!message) return;
		message.toAgentId = peerId;
		expect(() => store.enqueue(config.id, [invalid], 10_000)).toThrow("outside");
		expect(position(store, config.id)).toBe("0");
		expect(store.pending(config.id)).toBeNull();
	});
	test("waits for the existing native session", async () => {
		const f = fixture();
		f.adapter.ready = async () => false;
		await f.engine.tick();
		expect(f.submitted()).toBe(0);
		expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
		expect(position(f.store, f.config.id)).toBe("0");
	});
	test("retries overload with the same batch and keeps the receiver enabled", async () => {
		const f = fixture();
		const id = f.store.pending(f.config.id)?.id;
		let calls = 0;
		f.adapter.submit = async () => {
			if (++calls === 1) throw new DeliveryFailure("Overloaded", "codex_overloaded", "retry");
			return { harness: "codex", turnId: "turn-1" };
		};
		await f.engine.tick();
		expect(f.store.get(f.config.id).enabled).toBe(true);
		expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
		f.advance(1000);
		await f.engine.tick();
		const probe = f.store.pending(f.config.id);
		if (!probe || probe.kind !== "probe") throw new Error("Expected reconnect probe");
		f.store.acknowledge(f.config.id, probe.id);
		await f.engine.tick();
		expect(f.store.pending(f.config.id)?.id).toBe(id);
		expect(calls).toBe(3);
		if (!id) throw new Error("Expected batch");
		f.store.acknowledge(f.config.id, id);
		await f.engine.tick();
		expect(position(f.store, f.config.id)).toBe("1");
		expect(f.store.pending(f.config.id)).toBeNull();
	});
	test("reconciles uncertain acceptance before any repeat submission", async () => {
		const f = fixture();
		let calls = 0;
		f.adapter.submit = async () => {
			calls++;
			throw new TypeError("socket lost after write");
		};
		await f.engine.tick();
		expect(f.store.pending(f.config.id)?.phase).toBe("submitting");
		f.recover({ status: "unknown" });
		f.advance(31_000);
		await f.engine.tick();
		expect(calls).toBe(1);
		expect(position(f.store, f.config.id)).toBe("0");
		const pending = f.store.pending(f.config.id);
		if (!pending) throw new Error("Expected pending event");
		f.store.acknowledge(f.config.id, pending.id);
		f.advance(31_000);
		await f.engine.tick();
		expect(calls).toBe(1);
		expect(position(f.store, f.config.id)).toBe("1");
	});
	test("retains submitted evidence after reopening the database", () => {
		const f = fixture();
		const before = f.store.pending(f.config.id);
		if (!before) return;
		f.store.transition(f.config.id, before.id, "submitting");
		const reopened = new ReceiverStore(f.path);
		stores.push(reopened);
		expect(reopened.pending(f.config.id)).toMatchObject({ id: before.id, phase: "submitting" });
		expect(position(reopened, f.config.id)).toBe("0");
		expect(() => reopened.acquire(f.config.id)).toThrow("already owns");
	});
	test("stops on shared runtime revocation and retains the batch", async () => {
		const f = fixture();
		f.client.check = async () => {
			throw new DeliveryFailure("revoked", "receiver_unauthorized", "stop");
		};
		await f.engine.tick();
		expect(f.submitted()).toBe(0);
		expect(f.store.get(f.config.id).enabled).toBe(false);
		expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
		expect(position(f.store, f.config.id)).toBe("0");
	});
	test("does not resurrect a Claude acknowledgement that races with submission", async () => {
		const f = fixture();
		f.adapter.submit = async (envelope) => {
			f.store.acknowledge(f.config.id, envelope.id);
			return { harness: "claude" };
		};
		await f.engine.tick();
		expect(f.store.pending(f.config.id)).toBeNull();
		expect(position(f.store, f.config.id)).toBe("1");
	});
});

test("excludes a live worker process and recovers its durable lock after a crash", async () => {
	const { store, path } = storage();
	const config = receiver(store);
	const module = new URL("./store.ts", import.meta.url).pathname;
	const script = `import { ReceiverStore } from ${JSON.stringify(module)};
		const store = new ReceiverStore(${JSON.stringify(path)});
		store.acquire(${JSON.stringify(config.id)}); console.log("ready"); setInterval(() => {}, 1000);`;
	const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
	try {
		const reader = child.stdout.getReader();
		const ready = await reader.read();
		reader.releaseLock();
		expect(new TextDecoder().decode(ready.value)).toContain("ready");
		expect(() => store.acquire(config.id)).toThrow("already owns");
		child.kill("SIGKILL");
		await child.exited;
		const recovered = store.acquire(config.id);
		expect(store.assertWorker(config.id, recovered.owner)).toBe(true);
		recovered.release();
	} finally {
		child.kill();
		await child.exited;
	}
}, 10_000);

// Review r3953355397: queued time is not time spent awaiting native acknowledgement.
test("review: a batch waiting over two minutes gets a full receipt deadline after submission", async () => {
	const f = fixture();
	f.adapter.ready = async () => false;
	f.advance(180_000);
	await f.engine.tick();
	expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
	f.adapter.ready = async () => true;
	await f.engine.tick();
	expect(f.store.pending(f.config.id)?.phase).toBe("accepted");
	f.recover({ status: "accepted", receipt: { harness: "codex", turnId: "turn-1" } });
	await f.engine.tick();
	expect(f.store.get(f.config.id).status.state).toBe("awaiting_acknowledgement");
	f.advance(120_001);
	await f.engine.tick();
	expect(f.store.get(f.config.id).status.code).toBe("receipt_overdue");
});

test("receipt deadline survives reopening the journal and does not reset during reconciliation", async () => {
	const f = fixture();
	await f.engine.tick();
	expect(f.store.pending(f.config.id)?.submittedAt).toBe(10_000);
	const reopened = new ReceiverStore(f.path);
	stores.push(reopened);
	f.recover({ status: "accepted", receipt: { harness: "codex", turnId: "turn-1" } });
	let now = 129_999;
	const recovered = new ReceiverEngine(reopened, f.config.id, f.lease.owner, f.client, f.adapter, () => now);
	await recovered.tick();
	expect(reopened.get(f.config.id).status.state).toBe("awaiting_acknowledgement");
	expect(reopened.pending(f.config.id)?.submittedAt).toBe(10_000);
	now = 130_001;
	await recovered.tick();
	expect(reopened.get(f.config.id).status.code).toBe("receipt_overdue");
});

test("a proven absent submission starts a new receipt deadline on retry", async () => {
	const f = fixture();
	const pending = f.store.pending(f.config.id);
	if (!pending) throw new Error("Expected queued delivery");
	f.store.transition(f.config.id, pending.id, "submitting", undefined, 10_000);
	f.advance(180_000);
	f.recover({ status: "absent" });
	await f.engine.tick();
	expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
	expect(f.store.pending(f.config.id)?.submittedAt).toBeUndefined();
	await f.engine.tick();
	expect(f.store.pending(f.config.id)?.submittedAt).toBe(190_000);
	f.recover({ status: "accepted", receipt: { harness: "codex", turnId: "turn-1" } });
	await f.engine.tick();
	expect(f.store.get(f.config.id).status.state).toBe("awaiting_acknowledgement");
});

// Review r3953449479: simulate PID reuse without relying on the OS to recycle a chosen PID.
test("review: an unrelated live process cannot preserve a stale receiver lock", async () => {
	const { store } = storage();
	const config = receiver(store);
	const original = store.acquire(config.id);
	const unrelated = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
		stdout: "ignore",
		stderr: "pipe",
	});
	try {
		// Preserve the original owner's metadata, but its numeric PID now identifies somebody else.
		store.db.query("UPDATE worker_lock SET pid=? WHERE owner=?").run(unrelated.pid, original.owner);
		expect(store.worker(config.id)?.running ?? false).toBe(false);
		store.disable(config.id);
		store.stopWorker(config.id);
		expect(unrelated.exitCode).toBeNull();
		store.enable(config.id);
		const recovered = store.acquire(config.id);
		try {
			expect(store.assertWorker(config.id, recovered.owner)).toBe(true);
		} finally {
			recovered.release();
		}
	} finally {
		original.release();
		unrelated.kill();
		await unrelated.exited;
	}
});

test("an hour awaiting acknowledgement performs 120 periodic checks, not 3600", async () => {
	const f = fixture();
	let checks = 0;
	f.client.check = async () => {
		checks++;
	};
	await f.engine.tick();
	const submittedAt = f.store.pending(f.config.id)?.submittedAt;
	checks = 0;
	for (let second = 0; second < 3600; second++) {
		f.advance(1000);
		await f.engine.tick();
	}
	expect(checks).toBe(120);
	expect(f.submitted()).toBe(1);
	expect(f.store.pending(f.config.id)?.submittedAt).toBe(submittedAt);
});

test.each([false, true])("native waiting with generation=%s checks authorization on a cadence", async (generation) => {
	const f = fixture();
	let checks = 0;
	f.client.check = async () => {
		checks++;
	};
	f.adapter.ready = async () => false;
	let connectionGeneration = generation ? "connection" : undefined;
	Object.defineProperty(f.adapter, "connectionGeneration", { get: () => connectionGeneration });
	for (let second = 0; second < 60; second++) {
		await f.engine.tick();
		f.advance(1000);
	}
	expect(checks).toBe(2);
	expect(f.submitted()).toBe(0);
	connectionGeneration = "connection";
	f.adapter.ready = async () => true;
	f.client.check = async () => {
		throw new DeliveryFailure("Revoked before submit", "revoked", "stop");
	};
	await f.engine.tick();
	expect(f.submitted()).toBe(0);
	expect(f.store.get(f.config.id).enabled).toBe(false);
});

test("a native reoffer authorizes freshly even within the periodic interval", async () => {
	const f = fixture();
	await f.engine.tick();
	let offers = 0;
	f.adapter.reconcile = async (_pending, beforeSubmit) => {
		if (await beforeSubmit?.()) offers++;
		return { status: "accepted", receipt: { harness: "claude" } };
	};
	f.client.check = async () => {
		throw new DeliveryFailure("Revoked before reoffer", "revoked", "stop");
	};
	f.advance(1000);
	await f.engine.tick();
	expect(offers).toBe(0);
	expect(f.store.get(f.config.id).enabled).toBe(false);
	expect(f.store.pending(f.config.id)?.phase).toBe("accepted");
});

test("a programming TypeError stops dispatch instead of retrying", async () => {
	const f = fixture();
	f.adapter.ready = async () => {
		throw new TypeError("Invalid internal state");
	};
	await f.engine.tick();
	expect(f.store.get(f.config.id)).toMatchObject({
		enabled: false,
		status: { state: "needs_attention", code: "delivery_failed" },
	});
	expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
});

test.each([
	"retry",
	"stop",
] as const)("a definite %s Codex rejection restores the unsent batch", async (disposition) => {
	const f = fixture();
	f.adapter.submit = async () => {
		throw new DeliveryFailure("Rejected", "codex_rejected", disposition);
	};
	await f.engine.tick();
	expect(f.store.pending(f.config.id)?.phase).toBe("prepared");
	expect(f.store.get(f.config.id).enabled).toBe(disposition === "retry");
	expect(position(f.store, f.config.id)).toBe("0");
});

test("shutdown cancels an in-flight HTTP check without waiting for its timeout", async () => {
	const f = fixture();
	let rejectCheck: ((error: Error) => void) | undefined;
	f.client.check = () =>
		new Promise((_, reject) => {
			rejectCheck = reject;
		});
	f.client.close = () => rejectCheck?.(new DOMException("Cancelled", "AbortError"));
	const abort = new AbortController();
	const running = runReceiver(f.engine, () => true, abort.signal);
	while (!rejectCheck) await Bun.sleep(1);
	abort.abort();
	await running;
	expect(f.submitted()).toBe(0);
});

test("opening an initialized receiver database does not wait for a writer", () => {
	const f = fixture();
	f.store.db.exec("BEGIN IMMEDIATE");
	try {
		const started = Date.now();
		const reader = new ReceiverStore(f.path);
		try {
			expect(reader.get(f.config.id).receiver.id).toBe(f.config.id);
		} finally {
			reader.close();
		}
		expect(Date.now() - started).toBeLessThan(1000);
	} finally {
		f.store.db.exec("ROLLBACK");
	}
});
