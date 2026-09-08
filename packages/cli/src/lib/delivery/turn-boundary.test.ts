import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { claudeContext, codexContext, type SessionContext } from "@/lib/session-context";
import { SessionStore } from "@/lib/session-store";
import { CATCH_UP_MAX_MS, MAX_OFFERS, QUEUE_LIMIT, REOFFER_MS } from "./constants";
import { DeliveryDatabase } from "./database";
import { catchUp, eligibleReceiver, offerAtBoundary, readUntilIdle } from "./turn-boundary";
import type { DeliveryClient, Endpoint, Queued } from "./types";

const identityId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";
const peerId = "10000000-0000-4000-8000-000000000002";
const chatId = "30000000-0000-4000-8000-000000000001";
const generation = "2026-09-07T00:00:00.000Z";
const serverUrl = "https://yello.test";
const START = 2_000_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setEnv(name: string, value: string | undefined) {
	const previous = process.env[name];
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
	cleanups.push(() => {
		if (previous === undefined) delete process.env[name];
		else process.env[name] = previous;
	});
}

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

function fixture(options: { context?: SessionContext; endpoint?: Endpoint; batches?: number } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "yello-boundary-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	setEnv("YELLO_CONFIG_DIR", dir);
	const sessions = new SessionStore(DeliveryDatabase.open(join(dir, "receivers.sqlite")));
	cleanups.push(() => sessions.close());
	const context = options.context ?? codexContext("thread-a");
	const endpoint: Endpoint = options.endpoint ?? {
		harness: "codex",
		threadId: "thread-a",
		socketPath: join(dir, "control.sock"),
	};
	const { assignment, initialization } = sessions.select({
		context,
		serverUrl,
		identityId,
		runtimeId,
		handle: "owner/agent",
		endpoint,
	});
	const store = sessions.receivers;
	const id = assignment.receiverId;
	if (!id || !initialization) throw new Error("Expected an initializing receiver");
	const record = (event: DeliveryStreamEvent) => store.recordStreamEvent(id, initialization.owner, event, START);
	record({ type: "hello", identityId, runtimeId });
	record({ type: "source", source: { chatId, generation, position: "0" } });
	record({ type: "initialized" });
	for (let index = 0; index < (options.batches ?? 1); index++) record({ type: "batch", batch: batch(index) });
	initialization.release();
	return {
		dir,
		sessions,
		store,
		id,
		context,
		assignment,
		head: () => store.head(id),
		status: () => store.get(id).status,
	};
}

function offered(head: Queued | null) {
	if (!head || head.phase !== "offered") throw new Error("Expected an offered head");
	return head;
}

describe("eligibleReceiver", () => {
	test("returns the enabled receiver of an active auto assignment", () => {
		const f = fixture();
		const eligible = eligibleReceiver(f.sessions, f.context, serverUrl);
		expect(eligible).not.toBeNull();
		expect(eligible?.receiverId).toBe(f.id);
		expect(eligible?.receiver.id).toBe(f.id);
		expect(eligible?.assignment.revision).toBe(f.assignment.revision);
	});

	test("returns null without an assignment, for another server, or for another context", () => {
		const f = fixture();
		expect(eligibleReceiver(f.sessions, codexContext("thread-z"), serverUrl)).toBeNull();
		expect(eligibleReceiver(f.sessions, f.context, "https://other.test")).toBeNull();
	});

	test("returns null when the preference is paused or manual and again after resuming", () => {
		const f = fixture();
		f.sessions.setPreference(f.context.key, serverUrl, "paused");
		expect(eligibleReceiver(f.sessions, f.context, serverUrl)).toBeNull();
		expect(f.store.get(f.id).enabled).toBe(false);
		f.sessions.setPreference(f.context.key, serverUrl, "manual");
		expect(eligibleReceiver(f.sessions, f.context, serverUrl)).toBeNull();
		f.sessions.setPreference(f.context.key, serverUrl, "auto");
		expect(eligibleReceiver(f.sessions, f.context, serverUrl)?.receiverId).toBe(f.id);
	});

	test("returns null for a receiver that was disabled by a failure", () => {
		const f = fixture();
		f.store.disable(f.id, { state: "needs_attention", code: "missing_credentials" });
		expect(eligibleReceiver(f.sessions, f.context, serverUrl)).toBeNull();
	});

	test("returns null while an identity switch is pending", () => {
		const f = fixture();
		const lock = f.store.acquire(f.id);
		cleanups.push(() => lock.release());
		const { assignment } = f.sessions.select({
			context: f.context,
			serverUrl,
			identityId: "10000000-0000-4000-8000-000000000009",
			runtimeId,
			handle: "owner/other",
			endpoint: { harness: "codex", threadId: "thread-a", socketPath: join(f.dir, "control.sock") },
		});
		expect(assignment.state).toBe("switching");
		expect(eligibleReceiver(f.sessions, f.context, serverUrl)).toBeNull();
	});

	test("a Codex subagent thread is served at its own boundaries only, also after its push path was refused", () => {
		const subagent = codexContext("thread-sub");
		const f = fixture({
			context: subagent,
			endpoint: { harness: "codex", threadId: "thread-sub", socketPath: join(tmpdir(), "control.sock") },
		});
		expect(eligibleReceiver(f.sessions, subagent, serverUrl)?.receiverId).toBe(f.id);
		expect(eligibleReceiver(f.sessions, codexContext("thread-a"), serverUrl)).toBeNull();
		// The worker stepped aside because the app server refuses pushed input; the receiver stays enabled and
		// hooks keep offering at the thread's turn boundaries.
		f.store.status(f.id, { state: "idle", code: "codex_push_unsupported", message: "refused" });
		expect(f.store.get(f.id).enabled).toBe(true);
		expect(eligibleReceiver(f.sessions, subagent, serverUrl)?.receiverId).toBe(f.id);
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START)).not.toBeNull();
		expect(f.status()).toEqual({ state: "awaiting_receipt" });
	});

	test("a Claude context is served only while its main session is current for the harness PID", () => {
		setEnv("CLAUDE_PID", "4242");
		const context = claudeContext("session-1");
		const f = fixture({ context, endpoint: { harness: "claude", sessionId: "session-1" } });
		// No lifecycle fact yet: the hook has not reported a session, so the context is served.
		expect(eligibleReceiver(f.sessions, context, serverUrl)?.receiverId).toBe(f.id);
		f.sessions.registerNativeSession(4242, context.key);
		expect(eligibleReceiver(f.sessions, context, serverUrl)?.receiverId).toBe(f.id);
		// /clear started a new main session in the same process.
		f.sessions.registerNativeSession(4242, claudeContext("session-2").key);
		expect(eligibleReceiver(f.sessions, context, serverUrl)).toBeNull();
		// A different harness process is unrelated.
		setEnv("CLAUDE_PID", "4343");
		expect(eligibleReceiver(f.sessions, context, serverUrl)?.receiverId).toBe(f.id);
	});
});

describe("catchUp", () => {
	test("returns without error and without touching the receiver while another worker owns the endpoint", async () => {
		const f = fixture();
		const lock = f.store.acquire(f.id);
		cleanups.push(() => lock.release());
		const before = f.store.get(f.id);
		await catchUp(f.store, f.id, () => START);
		expect(f.store.get(f.id)).toEqual(before);
		expect(f.store.worker(f.id)).toMatchObject({ pid: process.pid, running: true });
		// The other holder still owns the lock: catchUp did not steal or release it.
		expect(() => f.store.acquire(f.id)).toThrow("already owns");
	});

	test("without credentials the receiver is stopped with needs_attention and the lock is released", async () => {
		const f = fixture();
		await catchUp(f.store, f.id, () => START);
		expect(f.store.get(f.id).enabled).toBe(false);
		expect(f.status()).toMatchObject({ state: "needs_attention", code: "missing_credentials" });
		expect(f.store.worker(f.id)).toBeNull();
		const lock = f.store.acquire(f.id);
		lock.release();
	});
});

describe("readUntilIdle", () => {
	test.each([
		QUEUE_LIMIT - 1,
		QUEUE_LIMIT,
	])("bounds a catch-up starting with %i batches and resumes without skipping", async (count) => {
		const f = fixture({ batches: count });
		const lock = f.store.acquire(f.id, "hook");
		cleanups.push(() => lock.release());
		let reads = 0;
		let closed = 0;
		const client: DeliveryClient = {
			check: async () => {},
			close: () => {
				closed++;
			},
			async *subscribe(request) {
				let index = Number(request.checkpoints[0]?.position);
				while (true) {
					reads++;
					yield { type: "batch", batch: batch(index++) };
				}
			},
		};
		await readUntilIdle(f.store, f.id, lock.owner, client, () => START);
		expect(f.store.depth(f.id)).toBe(QUEUE_LIMIT);
		expect(reads).toBe(QUEUE_LIMIT - count);
		expect(closed).toBe(1);
		offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START);
		f.store.acknowledge(f.id, offered(f.head()).id, START);
		await readUntilIdle(f.store, f.id, lock.owner, client, () => START);
		expect(f.store.depth(f.id)).toBe(QUEUE_LIMIT);
		expect(f.store.checkpoints(f.id)[0]?.position).toBe(String(QUEUE_LIMIT + 1));
	});

	test.each([false, true])("caps the next read at the remaining deadline (initialized: %s)", async (initialized) => {
		const f = fixture();
		const lock = f.store.acquire(f.id, "hook");
		cleanups.push(() => lock.release());
		let now = START;
		let release = () => {};
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const client: DeliveryClient = {
			check: async () => {},
			close: release,
			async *subscribe() {
				now += CATCH_UP_MAX_MS - 1;
				yield initialized ? { type: "initialized" } : { type: "hello", identityId, runtimeId };
				await pending;
			},
		};
		await readUntilIdle(f.store, f.id, lock.owner, client, () => now);
	}, 500);
});

describe("offerAtBoundary", () => {
	test("returns null for an empty queue", () => {
		const f = fixture({ batches: 0 });
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START)).toBeNull();
		expect(f.status().state).not.toBe("awaiting_receipt");
	});

	test("the first offer records a hook offer and returns the delivery document", () => {
		const f = fixture();
		const content = offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START);
		expect(content).not.toBeNull();
		const head = offered(f.head());
		expect(head.offers).toBe(1);
		expect(head.offeredAt).toBe(START);
		expect(head.offer).toEqual({ via: "hook", at: START, event: "UserPromptSubmit" });
		expect(f.status()).toEqual({ state: "awaiting_receipt" });
		const document = JSON.parse(content ?? "");
		expect(document).toMatchObject({
			type: "yello.delivery",
			batchId: head.id,
			receiverId: f.id,
			identityId,
			assignmentRevision: f.assignment.revision,
			start: "0",
			end: "1",
		});
		const selector = `--receiver ${f.id} --batch ${head.id} --revision ${f.assignment.revision}`;
		expect(document.readCommand).toBe(`yello delivery read ${selector}`);
		expect(document.acknowledgeCommand).toBe(`yello delivery ack ${selector}`);
		expect(document.replyCommand).toBe(`yello delivery reply ${selector}`);
		expect(document.messages).toHaveLength(1);
		expect(document.messages[0]).toMatchObject({ messageId: "m0", toAgentId: identityId });
		expect(typeof document.instructions).toBe("string");
	});

	test("does not re-offer inside the receipt window on either event", () => {
		const f = fixture();
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START)).not.toBeNull();
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START + 1)).toBeNull();
		expect(offerAtBoundary(f.store, f.id, "Stop", false, START + REOFFER_MS - 1)).toBeNull();
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START + REOFFER_MS - 1)).toBeNull();
		expect(offered(f.head()).offers).toBe(1);
	});

	test("re-offers after the window and records the boundary event of the repeat", () => {
		const f = fixture();
		const first = offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START);
		const second = offerAtBoundary(f.store, f.id, "Stop", false, START + REOFFER_MS);
		expect(second).toBe(first);
		const head = offered(f.head());
		expect(head.offers).toBe(2);
		expect(head.offeredAt).toBe(START + REOFFER_MS);
		expect(head.offer).toEqual({ via: "hook", at: START + REOFFER_MS, event: "Stop" });
	});

	test("Stop with stop_hook_active never repeats an outstanding offer, even after the window", () => {
		const f = fixture();
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START)).not.toBeNull();
		expect(offerAtBoundary(f.store, f.id, "Stop", true, START + REOFFER_MS * 2)).toBeNull();
		expect(offered(f.head()).offers).toBe(1);
		// UserPromptSubmit is unaffected by the Stop flag.
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", true, START + REOFFER_MS * 2)).not.toBeNull();
		expect(offered(f.head()).offers).toBe(2);
	});

	test("Stop with stop_hook_active leaves a new head queued until the next prompt", () => {
		const f = fixture();
		expect(offerAtBoundary(f.store, f.id, "Stop", true, START)).toBeNull();
		expect(f.head()).toMatchObject({ phase: "queued", offers: 0 });
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", true, START)).not.toBeNull();
	});

	test("after MAX_OFFERS the receiver reports receipt_overdue and offers nothing more", () => {
		const f = fixture();
		const batchId = f.head()?.id;
		for (let offer = 0; offer < MAX_OFFERS; offer++)
			expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START + offer * REOFFER_MS)).not.toBeNull();
		expect(offered(f.head()).offers).toBe(MAX_OFFERS);
		expect(f.status()).toEqual({ state: "awaiting_receipt" });
		// Inside the window after the last offer nothing changes yet.
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START + MAX_OFFERS * REOFFER_MS - 1)).toBeNull();
		expect(f.status()).toEqual({ state: "awaiting_receipt" });
		expect(offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START + MAX_OFFERS * REOFFER_MS)).toBeNull();
		expect(f.status()).toMatchObject({ state: "needs_attention", code: "receipt_overdue" });
		expect(f.status().message).toContain(batchId);
		expect(offerAtBoundary(f.store, f.id, "Stop", false, START + (MAX_OFFERS + 5) * REOFFER_MS)).toBeNull();
		expect(offered(f.head())).toMatchObject({ id: batchId, offers: MAX_OFFERS });
		expect(f.store.get(f.id).enabled).toBe(true);
	});

	test("acknowledging the head lets the next batch be offered fresh", () => {
		const f = fixture({ batches: 2 });
		offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START);
		const first = offered(f.head());
		expect(f.store.acknowledge(f.id, first.id, START + 10)).toBe(true);
		const content = offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START + 20);
		const second = offered(f.head());
		expect(second.id).not.toBe(first.id);
		expect(second.offers).toBe(1);
		expect(JSON.parse(content ?? "")).toMatchObject({ batchId: second.id, start: "1", end: "2" });
	});

	test("probes are offered through the hook too, ahead of batches", () => {
		const f = fixture();
		f.store.connected(f.id, "gen-7", START);
		f.store.ensureProbe(f.id, START);
		const content = offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START);
		const head = offered(f.head());
		expect(head.kind).toBe("probe");
		expect(head.offer.via).toBe("hook");
		const document = JSON.parse(content ?? "");
		expect(document).toMatchObject({
			type: "yello.probe",
			batchId: head.id,
			receiverId: f.id,
			connectionGeneration: "gen-7",
		});
		expect(document.acknowledgeCommand).toBe(
			`yello delivery ack --receiver ${f.id} --batch ${head.id} --revision ${f.assignment.revision} --connection gen-7`,
		);
		expect(document).not.toHaveProperty("readCommand");
		expect(f.store.acknowledge(f.id, head.id, START + 1)).toBe(true);
		expect(f.store.connection(f.id)?.verifiedAt).toBe(START + 1);
		expect(JSON.parse(offerAtBoundary(f.store, f.id, "Stop", false, START + 2) ?? "").type).toBe("yello.delivery");
	});

	test("refuses to record an offer for a disabled receiver (eligibleReceiver filters these first)", () => {
		const f = fixture();
		f.sessions.setPreference(f.context.key, serverUrl, "paused");
		expect(() => offerAtBoundary(f.store, f.id, "UserPromptSubmit", false, START)).toThrow("disabled");
		expect(f.head()?.phase).toBe("queued");
	});
});
