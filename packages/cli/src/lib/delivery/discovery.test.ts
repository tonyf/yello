import { expect, spyOn, test } from "bun:test";
import type { DiscoveryChat, DiscoveryEvent } from "@yellobook/server/chat-discovery";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import { ChatDiscovery, type DiscoveryApi } from "./discovery";
import { TestClock } from "./fixtures/test-clock";
import { clockDelay } from "./lifecycle-types";

const chat = (): DiscoveryChat => ({
	id: crypto.randomUUID(),
	agentAId: crypto.randomUUID(),
	agentBId: crypto.randomUUID(),
	createdAt: "",
	participants: [],
});

async function until(predicate: () => boolean) {
	const deadline = Date.now() + 3500;

	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("Condition timed out");
		await Bun.sleep(10);
	}
}

function fixture(page: DiscoveryApi["discoveryPage"], events?: DiscoveryApi["discoveryEvents"]) {
	const abort = new AbortController(),
		snapshots: DiscoveryChat[][] = [],
		failures: unknown[] = [],
		activity: string[] = [];

	const queue: DiscoveryEvent[] = [];

	const discovery = new ChatDiscovery({
		signal: abort.signal,
		intervalMs: 100,
		api: {
			discoveryPage: page,
			discoveryEvents:
				events ??
				async function* (signal) {
					yield { type: "ready" };

					while (!signal.aborted) {
						const event = queue.shift();

						if (event) yield event;
						else await requestDelay(5, signal).catch(() => {});
					}
				},
		},
		snapshot: (chats) => snapshots.push(chats),
		failure: (error) => failures.push(error),
		activity: (id) => activity.push(id),
	});

	const task = discovery.run();

	return {
		discovery,
		snapshots,
		failures,
		activity,
		queue,
		close: async () => {
			abort.abort();
			await task;
		},
	};
}

test("pagination publishes only complete snapshots and catches a membership change during traversal", async () => {
	const a = chat(),
		b = chat(),
		c = chat();

	let pages = 0;

	const f = fixture(async (cursor) => {
		pages++;

		if (cursor) return { data: [b], cursor: null };

		return { data: pages <= 2 ? [a] : [a, c], cursor: "next" };
	});

	try {
		await until(() => f.snapshots.some((snapshot) => snapshot.length === 3));
		expect(f.snapshots[0]?.map((item) => item.id)).toEqual([a.id, b.id]);
		expect(f.snapshots.every((snapshot) => snapshot.some((item) => item.id === b.id))).toBe(true);
	} finally {
		await f.close();
	}
});

test("a failed later page never removes previously known chats and repeated cursors fail closed", async () => {
	const a = chat(),
		b = chat();

	let fail = false;

	const f = fixture(async (cursor) => {
		if (cursor && fail) throw new CliError("Unavailable", "http_503", 503);

		return cursor ? { data: [b], cursor: null } : { data: [a], cursor: "next" };
	});

	try {
		await until(() => f.snapshots.length === 1);
		fail = true;
		f.discovery.reconcile();
		await until(() => f.failures.length === 1);
		expect(f.snapshots).toHaveLength(1);
		expect(f.snapshots[0]).toHaveLength(2);
	} finally {
		await f.close();
	}

	const repeated = fixture(async () => ({ data: [a], cursor: "same" }));

	try {
		await until(() => repeated.failures.length === 1);
		expect(repeated.snapshots).toHaveLength(0);
		expect(repeated.failures[0]).toMatchObject({ code: "invalid_discovery_cursor" });
	} finally {
		await repeated.close();
	}
});

test("missing feed readiness falls back to metadata polling and reports degradation", async () => {
	const a = chat();

	const f = fixture(
		async () => ({ data: [a], cursor: null }),
		async function* () {
			yield* [];
			throw new CliError("Unavailable", "http_503", 503);
		},
	);

	try {
		await until(() => f.snapshots.length > 0);
		expect(f.discovery.status()).toMatchObject({ state: "degraded" });
	} finally {
		await f.close();
	}
});

test("duplicate activity hints remain advisory and reconnect readiness reconciles membership", async () => {
	const a = chat();
	let connections = 0;

	const f = fixture(
		async () => ({ data: connections > 1 ? [a] : [], cursor: null }),
		async function* (signal) {
			connections++;
			yield { type: "ready" };
			yield { type: "chat_activity", chatId: a.id };
			yield { type: "chat_activity", chatId: a.id };

			if (connections > 1) await requestDelay(10000, signal).catch(() => {});
		},
	);

	try {
		await until(() => f.snapshots.some((snapshot) => snapshot.length === 1));
		expect(f.activity).toContain(a.id);
	} finally {
		await f.close();
	}
});

test("T10 discovery resync hints cannot bypass a failed traversal's deadline", async () => {
	const clock = new TestClock(),
		abort = new AbortController();

	const snapshots: DiscoveryChat[][] = [];
	let calls = 0;

	const discovery = new ChatDiscovery({
		clock,
		signal: abort.signal,
		intervalMs: 100,
		api: {
			async discoveryPage() {
				if (++calls === 1) throw new CliError("Try later", "unavailable", 503);

				return { data: [], cursor: null };
			},
			async *discoveryEvents(signal) {
				yield { type: "ready" };
				await clockDelay(clock, 100000, signal);
			},
		},
		snapshot: (chats) => snapshots.push(chats),
		activity() {},
		failure() {},
	});

	const running = discovery.run();

	try {
		await clock.flush();
		expect(calls).toBe(1);

		for (let i = 0; i < 49; i++) {
			discovery.reconcile();
			await clock.advance(100);
		}

		expect(calls).toBe(1);
		expect(discovery.status().state).toBe("degraded");
		await clock.advance(100);
		expect(calls).toBe(2);
		expect(snapshots).toHaveLength(1);
		expect(discovery.status().state).toBe("ready");
	} finally {
		abort.abort();
		await running;
	}

	expect(clock.pending).toBe(0);
});

test("idle discovery sleeps until repair, and resync bursts coalesce without losing traversal-time changes", async () => {
	const clock = new TestClock(),
		lifetime = new AbortController();

	let calls = 0;
	let duringTraversal: (() => void) | undefined;

	const discovery = new ChatDiscovery({
		clock,
		signal: lifetime.signal,
		api: {
			async discoveryPage() {
				calls++;
				duringTraversal?.();

				return { data: [], cursor: null };
			},
			async *discoveryEvents(signal) {
				yield { type: "ready" };
				await clockDelay(clock, 100000, signal);
			},
		},
		snapshot() {},
		activity() {},
		failure() {},
	});

	const running = discovery.run();
	await clock.flush();
	const schedule = spyOn(clock, "schedule");

	try {
		expect(calls).toBe(1);
		await clock.advance(26000);
		expect(schedule).not.toHaveBeenCalled();
		expect(calls).toBe(1);
		duringTraversal = () => {
			discovery.reconcile();
			duringTraversal = undefined;
		};

		for (let i = 0; i < 100; i++) discovery.reconcile();
		await clock.flush();
		expect(calls).toBe(2);
		await clock.advance(99);
		expect(calls).toBe(2);
		await clock.advance(1);
		expect(calls).toBe(3);
	} finally {
		schedule.mockRestore();
		lifetime.abort();
		await running;
	}

	expect(clock.pending).toBe(0);
});
