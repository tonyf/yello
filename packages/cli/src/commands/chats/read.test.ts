import { expect, spyOn, test } from "bun:test";
import { CliError, OutputClosedError } from "@/lib/json-output";
import * as runtimeModule from "@/lib/runtime";
import read, { follow } from "./read";

for (const closeConsumer of [false, true]) {
	test(`follow waits for stdout before consuming another event (closed: ${closeConsumer})`, async () => {
		let advanced = false;
		const blocked = Promise.withResolvers<void>();

		const runtime = {
			serverUrl: "https://example.test",
			agent: { id: "agent", handle: "alice/worker" },
			api: {
				messages: async () => ({ data: [], hasMore: false, liveCursor: "start" }),
				async *stream() {
					yield { cursor: "after-message", entry: { record: { type: "chat.message" } } };
					advanced = true;
					throw new CliError("End fixture", "end_fixture");
				},
			},
		} as unknown as runtimeModule.AgentRuntime;

		const run = spyOn(runtimeModule, "withAgentRuntime").mockImplementation(async (callback) => callback(runtime));
		let writes = 0;

		const output = spyOn(process.stdout, "write").mockImplementation(() => {
			if (++writes === 2) {
				blocked.resolve();

				return false;
			}

			return true;
		});

		const result = Promise.resolve(read.run!({ values: { chat: "chat", limit: 100, follow: true } } as never)).then(
			() => null,
			(error: unknown) => error,
		);

		try {
			await blocked.promise;
			await Bun.sleep(5);
			expect(advanced).toBe(false);
			process.stdout.emit(closeConsumer ? "close" : "drain");
			const error = await result;

			if (closeConsumer) {
				expect(error).toBeInstanceOf(OutputClosedError);
				expect(advanced).toBe(false);
			} else {
				expect(error).toMatchObject({ code: "end_fixture" });
				expect(advanced).toBe(true);
			}
		} finally {
			process.stdout.emit("drain");
			await result;
			output.mockRestore();
			run.mockRestore();
		}
	});
}

test("follow honors server cooldown and backs off until stream progress", async () => {
	const waits: number[] = [];
	const cursors: string[] = [];
	let calls = 0;

	const runtime = {
		serverUrl: "https://example.test",
		agent: { id: "agent", handle: "alice/worker" },
		api: {
			async *stream(_chat: string, options: { cursor: string }) {
				cursors.push(options.cursor);

				if (++calls === 1) throw new CliError("Rate limited", "http_429", 429, undefined, undefined, 7);

				if (calls === 3) yield { cursor: "progress", entry: { record: null } };
				throw new CliError("Unavailable", "http_503", 503);
			},
		},
	} as unknown as runtimeModule.AgentRuntime;

	await follow(runtime, "chat", "start", undefined, async (ms) => {
		waits.push(ms);

		if (waits.length === 4) process.emit("SIGTERM");
	});
	expect(waits[0]).toBeGreaterThanOrEqual(7000);
	expect(waits[1]).toBeGreaterThanOrEqual(2000);
	expect(waits[2]).toBeGreaterThanOrEqual(1000);
	expect(waits[2]).toBeLessThan(2000);
	expect(waits[3]).toBeGreaterThanOrEqual(2000);
	expect(cursors).toEqual(["start", "start", "start", "progress"]);
});

for (const pretty of [true, false]) {
	test(`snapshot and follow preserve output mode and runtime attribution (pretty: ${pretty})`, async () => {
		const entry = {
			timestamp: "2026-09-09T12:00:00.000Z",
			record: { type: "chat.message", message: { fromAgentId: "sender", content: "Hello world" } },
		};

		const runtime = {
			serverUrl: "https://example.test",
			agent: { id: "acting-agent", handle: "alice/worker" },
			api: {
				messages: async () => ({ data: [entry], hasMore: false, liveCursor: "start" }),
				async *stream() {
					yield { cursor: "after", entry };
					throw new CliError("Stop", "test_done");
				},
			},
		} as unknown as runtimeModule.AgentRuntime;

		const run = spyOn(runtimeModule, "withAgentRuntime").mockImplementation(async (callback) => callback(runtime));
		const writes: string[] = [];

		const output = spyOn(process.stdout, "write").mockImplementation((value) => {
			writes.push(String(value));

			return true;
		});

		try {
			await expect(
				read.run!({ values: { chat: "chat", limit: 100, follow: true, pretty } } as never),
			).rejects.toMatchObject({ code: "test_done" });
			expect(writes).toHaveLength(2);

			for (const value of writes) {
				if (pretty) expect(value).toBe("[2026-09-09T12:00:00.000Z] sender: Hello world\n");
				else
					expect(JSON.parse(value)).toMatchObject({
						command: "chats.read",
						meta: { serverUrl: "https://example.test", agentId: "acting-agent", handle: "alice/worker" },
					});
			}
		} finally {
			output.mockRestore();
			run.mockRestore();
		}
	});
}

test("clean transcript rollovers reset reconnect failures", async () => {
	let calls = 0;

	const runtime = {
		api: {
			async *stream() {
				if (++calls <= 2) throw new CliError("Unavailable", "http_503", 503);
				yield* [];
			},
		},
	} as unknown as runtimeModule.AgentRuntime;

	const waits: number[] = [];
	await follow(runtime, "chat", "start", undefined, async (ms) => {
		waits.push(ms);

		if (waits.length === 8) process.emit("SIGTERM");
	});
	expect(waits[1]).toBeGreaterThanOrEqual(2000);

	for (const ms of waits.slice(2)) {
		expect(ms).toBeGreaterThanOrEqual(1000);
		expect(ms).toBeLessThan(1500);
	}
});
