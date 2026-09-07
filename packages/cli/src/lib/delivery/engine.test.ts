import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryCursor } from "@yellobook/server/delivery-protocol";
import { ReceiverEngine } from "./engine";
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
function receiver(threadId = "thread-a"): Receiver {
	return {
		id: crypto.randomUUID(),
		serverUrl: "https://yello.test",
		runtimeId,
		identityId,
		handle: "owner/agent",
		endpoint: { harness: "codex", threadId, socketPath: "/tmp/control.sock" },
		createdAt: 10_000,
		replay: false,
	};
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
function page(sources = [source], next: string | null = null) {
	return { identityId, runtimeId, sources, next };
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
	const config = receiver();
	store.create(config);
	store.discover(config.id, page(), 10_000);
	store.enqueue(config.id, [batch()], 10_000);
	const lease = store.acquire(config.id);
	let time = 10_000;
	let submitted = 0;
	let recovery: Recovery = { status: "acknowledged" };
	const client: DeliveryClient = { check: async () => {}, discover: async () => page(), poll: async () => [] };
	const adapter: NativeAdapter = {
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
		const a = receiver();
		const b = receiver("thread-b");
		for (const config of [a, b]) {
			store.create(config);
			store.discover(config.id, page(), 10_000);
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
	test("resumes initial pagination and starts future chats from zero", () => {
		const { store } = storage();
		const config = receiver();
		store.create(config);
		store.discover(config.id, page([{ ...source, position: "10" }], source.chatId), 10_000);
		expect(store.get(config.id).initialDone).toBe(false);
		expect(store.get(config.id).scanAfter).toBe(source.chatId);
		store.discover(config.id, page([], null), 10_000);
		const future = { ...source, chatId: crypto.randomUUID(), position: "5" };
		store.discover(config.id, page([{ ...source, position: "20" }, future]), 40_000);
		expect(position(store, config.id)).toBe("10");
		expect(position(store, config.id, future.chatId)).toBe("0");
	});
	test("rejects changed generations atomically", () => {
		const { store } = storage();
		const config = receiver();
		store.create(config);
		store.discover(config.id, page(), 10_000);
		const next = { ...source, chatId: crypto.randomUUID() };
		expect(() =>
			store.discover(config.id, page([next, { ...source, generation: "2026-09-08T00:00:00.000Z" }]), 40_000),
		).toThrow("recreated");
		expect(position(store, config.id, next.chatId)).toBeUndefined();
		expect(position(store, config.id)).toBe("0");
	});
	test("bounds the queue and polls sources fairly", () => {
		const { store } = storage();
		const config = receiver();
		store.create(config);
		const sources = Array.from({ length: 9 }, () => ({ ...source, chatId: crypto.randomUUID() }));
		store.discover(config.id, page(sources), 10_000);
		const first = store.dueSources(config.id, 10_000);
		expect(first).toHaveLength(8);
		store.enqueue(
			config.id,
			first.map((s) => ({
				source: { chatId: s.chatId, generation: s.generation },
				start: "0",
				end: "0",
				tail: "0",
				messages: [],
			})),
			10_000,
		);
		const next = store.dueSources(config.id, 10_100);
		expect(next).toHaveLength(1);
		expect(first.some((s) => s.chatId === next[0]?.chatId)).toBe(false);
	});
	test("rejects the wrong recipient without consuming a range", () => {
		const { store } = storage();
		const config = receiver();
		store.create(config);
		store.discover(config.id, page(), 10_000);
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
		expect(f.store.pending(f.config.id)?.id).toBe(id);
		expect(calls).toBe(2);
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
		f.recover({ status: "acknowledged" });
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
	const config = receiver();
	store.create(config);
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
