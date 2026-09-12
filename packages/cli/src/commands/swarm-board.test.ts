import { expect, mock, spyOn, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import "./swarm";
import { emitUpdates, followSwarm } from "./swarm-board";

function fixture() {
	const notifications = [
		{ id: "one", postId: "post" },
		{ id: "two", postId: null },
	];
	const api = {
		swarmNotifications: mock(async () => ({ notifications, hasMore: false })),
		swarmPost: mock(async () => ({
			post: { id: "post", author: "alice/worker", body: "hello\x1b[31m", createdAt: "today" },
		})),
		swarmBoard: mock(async () => ({ brief: { body: "brief" } })),
		readSwarmNotifications: mock(async (_id: string, _ids: string[]) => ({ read: 2 })),
		async *swarmEvents(_id: string, _signal: AbortSignal): AsyncGenerator<void> {
			yield;
		},
	};
	const runtime = {
		api,
		serverUrl: "https://example.test",
		agent: { id: "agent", handle: "alice/worker" },
	} as unknown as AgentRuntime;
	return { api, runtime, notifications };
}
function output() {
	const lines: string[] = [];
	const spy = spyOn(process.stdout, "write").mockImplementation(((text: string, callback: (error?: Error) => void) => {
		lines.push(text);
		callback();
		return true;
	}) as typeof process.stdout.write);
	return { lines, spy };
}

for (const markdown of [false, true])
	test(`drains initial backlog and all pages in order (${markdown})`, async () => {
		const { api, runtime, notifications } = fixture();
		api.swarmNotifications.mockResolvedValueOnce({ notifications: [notifications[0]!], hasMore: true });
		api.swarmNotifications.mockResolvedValueOnce({ notifications: [notifications[1]!], hasMore: false });
		api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
		const { lines, spy } = output();
		try {
			await followSwarm(runtime, "swarm", markdown, async () => {
				process.emit("SIGINT");
			});
			expect(api.readSwarmNotifications.mock.calls).toEqual([
				["swarm", ["one"]],
				["swarm", ["two"]],
			]);
			expect(lines).toHaveLength(2);
			if (markdown) {
				expect(lines[0]).toContain("hello");
				expect(lines[0]).not.toContain("\x1b");
			} else
				expect(JSON.parse(lines[0]!)).toMatchObject({
					command: "swarm.update",
					data: { notification: { id: "one" } },
					meta: { agentId: "agent", serverUrl: "https://example.test" },
				});
		} finally {
			spy.mockRestore();
		}
	});

test("ready repairs subscribe/drain race and duplicate hints never overlap drains", async () => {
	const { api, runtime, notifications } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
	api.swarmEvents = async function* () {
		api.swarmNotifications.mockResolvedValueOnce({ notifications, hasMore: false });
		yield; // Committed between the initial drain and subscription readiness.
		yield;
		yield;
	};
	const { lines, spy } = output();
	try {
		await followSwarm(runtime, "swarm", false, async () => {
			process.emit("SIGTERM");
		});
		expect(lines).toHaveLength(2);
		expect(api.readSwarmNotifications).toHaveBeenCalledTimes(1);
		expect(api.swarmNotifications).toHaveBeenCalledTimes(4);
	} finally {
		spy.mockRestore();
	}
});

test("reconnect ready repairs missed activity and repeated short streams back off", async () => {
	const { api, runtime, notifications } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
	let connections = 0;
	api.swarmEvents = async function* () {
		connections++;
		if (connections === 1) throw new CliError("Unavailable", "http_503", 503);
		if (connections === 2) api.swarmNotifications.mockResolvedValueOnce({ notifications, hasMore: false });
		yield;
	};
	const waits: number[] = [];
	const { lines, spy } = output();
	try {
		await followSwarm(runtime, "swarm", false, async (ms) => {
			waits.push(ms);
			if (waits.length === 3) process.emit("SIGTERM");
		});
		expect(lines).toHaveLength(2);
		expect(waits[0]).toBeGreaterThanOrEqual(1000);
		expect(waits[1]).toBeGreaterThanOrEqual(2000);
		expect(waits[2]).toBeGreaterThanOrEqual(4000);
	} finally {
		spy.mockRestore();
	}
});

for (const mode of ["fetch", "output", "cancel"] as const)
	test(`partial batch remains unread on ${mode}`, async () => {
		const { api, runtime } = fixture();
		const lifetime = new AbortController();
		let writes = 0;
		const spy = spyOn(process.stdout, "write").mockImplementation(((
			_text: string,
			callback: (error?: Error) => void,
		) => {
			writes++;
			callback(mode === "output" && writes === 2 ? new Error("Output failed") : undefined);
			if (mode === "cancel") lifetime.abort();
			return true;
		}) as typeof process.stdout.write);
		if (mode === "fetch") api.swarmBoard.mockRejectedValueOnce(new Error("Fetch failed"));
		try {
			if (mode === "cancel") await emitUpdates(runtime, "swarm", false, lifetime.signal);
			else await expect(emitUpdates(runtime, "swarm", false, lifetime.signal)).rejects.toThrow();
			expect(api.readSwarmNotifications).not.toHaveBeenCalled();
			expect(writes).toBe(mode === "output" ? 2 : 1);
		} finally {
			spy.mockRestore();
		}
	});

test("cancellation releases blocked output and pending stream, without acknowledging", async () => {
	const { api, runtime } = fixture();
	const blocked = Promise.withResolvers<void>();
	const spy = spyOn(process.stdout, "write").mockImplementation(() => {
		blocked.resolve();
		return false;
	});
	const before = process.listenerCount("SIGTERM");
	const run = followSwarm(runtime, "swarm");
	try {
		await blocked.promise;
		process.emit("SIGTERM");
		await run;
		expect(api.readSwarmNotifications).not.toHaveBeenCalled();
		expect(process.listenerCount("SIGTERM")).toBe(before);
	} finally {
		spy.mockRestore();
	}
});

for (const status of [401, 403, 404, 409])
	test(`terminal HTTP ${status} never retries`, async () => {
		const { api, runtime } = fixture();
		api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
		api.swarmEvents = async function* () {
			yield* [];
			throw new CliError("Denied", "denied", status);
		};
		const wait = mock(async () => {});
		await expect(followSwarm(runtime, "swarm", false, wait)).rejects.toMatchObject({ status });
		expect(wait).not.toHaveBeenCalled();
	});

test("idle subscription makes no REST calls and stops on SIGINT", async () => {
	const { api, runtime } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
	const subscribed = Promise.withResolvers<void>();
	api.swarmEvents = async function* (_id, signal) {
		yield;
		subscribed.resolve();
		await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
	};
	const run = followSwarm(runtime, "swarm");
	await subscribed.promise;
	await Bun.sleep(10);
	expect(api.swarmNotifications).toHaveBeenCalledTimes(2);
	process.emit("SIGINT");
	await run;
});

test("a successful stdout.write return does not acknowledge before its callback", async () => {
	const { api, runtime, notifications } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [notifications[0]!], hasMore: false });
	const blocked = Promise.withResolvers<void>();
	let complete: (() => void) | undefined;
	const spy = spyOn(process.stdout, "write").mockImplementation(((_text: string, callback: () => void) => {
		complete = callback;
		blocked.resolve();
		return true;
	}) as typeof process.stdout.write);
	try {
		const run = emitUpdates(runtime, "swarm", false, new AbortController().signal);
		await blocked.promise;
		expect(api.readSwarmNotifications).not.toHaveBeenCalled();
		complete?.();
		await run;
		expect(api.readSwarmNotifications).toHaveBeenCalledWith("swarm", ["one"]);
	} finally {
		spy.mockRestore();
	}
});

test("bounded repair restarts a stalled stream and refetches when events stay unavailable", async () => {
	const { api, runtime, notifications } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
	const subscribed = Promise.withResolvers<void>();
	let expire: (() => void) | undefined;
	const originalTimeout = globalThis.setTimeout;
	const timer = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number) => {
		if (ms === 75_000) expire = callback;
		return originalTimeout(callback, ms);
	}) as typeof setTimeout);
	let now = 0;
	const clock = spyOn(performance, "now").mockImplementation(() => now);
	let connections = 0;
	api.swarmEvents = async function* (_id, signal) {
		connections++;
		if (connections === 1) {
			yield;
			subscribed.resolve();
			await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
		} else throw new CliError("Unavailable", "http_503", 503);
	};
	const { lines, spy } = output();
	try {
		const run = followSwarm(runtime, "swarm", false, async () => {
			if (connections === 2) process.emit("SIGTERM");
		});
		await subscribed.promise;
		api.swarmNotifications.mockResolvedValueOnce({ notifications, hasMore: false });
		now = 75_001;
		expire?.();
		await run;
		expect(connections).toBe(2);
		expect(lines).toHaveLength(2);
	} finally {
		timer.mockRestore();
		clock.mockRestore();
		spy.mockRestore();
	}
});

test("retry waits honor server cooldown and remain cancellable", async () => {
	const { api, runtime } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
	api.swarmEvents = async function* () {
		yield* [];
		throw new CliError("Rate limited", "limited", 429, undefined, undefined, 90);
	};
	await followSwarm(runtime, "swarm", false, async (ms, signal) => {
		expect(ms).toBeGreaterThanOrEqual(90_000);
		process.emit("SIGTERM");
		expect(signal.aborted).toBe(true);
	});
});

test("a new event wakes a caught-up follower and acknowledges its new batch", async () => {
	const { api, runtime, notifications } = fixture();
	api.swarmNotifications.mockResolvedValue({ notifications: [], hasMore: false });
	const subscribed = Promise.withResolvers<void>();
	const changed = Promise.withResolvers<void>();
	const acknowledged = Promise.withResolvers<void>();
	api.readSwarmNotifications.mockImplementation(async () => {
		acknowledged.resolve();
		return { read: 2 };
	});
	api.swarmEvents = async function* (_id, signal) {
		yield;
		subscribed.resolve();
		await changed.promise;
		yield;
		if (!signal.aborted)
			await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
	};
	const { lines, spy } = output();
	try {
		const run = followSwarm(runtime, "swarm");
		await subscribed.promise;
		expect(lines).toHaveLength(0);
		api.swarmNotifications.mockResolvedValueOnce({ notifications, hasMore: false });
		changed.resolve();
		await acknowledged.promise;
		process.emit("SIGTERM");
		await run;
		expect(lines).toHaveLength(2);
		expect(api.readSwarmNotifications).toHaveBeenCalledWith("swarm", ["one", "two"]);
	} finally {
		spy.mockRestore();
	}
});
