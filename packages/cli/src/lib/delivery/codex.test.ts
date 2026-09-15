import { expect, test } from "bun:test";
import { CodexAdapter, classifyTurnStart } from "./codex";
import { CodexRpc, CodexRpcError, CodexTransportError } from "./codex-rpc";
import { CODEX_THREAD_LIST_LIMIT, READINESS_MAX_AGE_MS } from "./constants";
import { fakeCodexServer } from "./fixtures/fake-codex-server";
import type { NativePresentation } from "./offer";

const presentation: NativePresentation = {
	kind: "message",
	content: '{"type":"yello.delivery"}',
	receiverId: "receiver",
	batchId: "batch",
	chatId: "chat",
	receipt: "receipt",
	peerId: "peer",
	messages: [],
	ack: "yello delivery ack",
};

test("thread names refresh on attach and reconnect, and only matching events notify name subscribers", async () => {
	const server = fakeCodexServer();
	const disconnected = Promise.withResolvers<void>();
	const adapter = CodexAdapter.forSocket("one", server.path, undefined, () => disconnected.resolve());
	const names: Array<string | undefined> = [];
	const stop = adapter.onNameChange((name) => names.push(name));
	let readinessChanges = 0;
	adapter.onReadinessChange(() => readinessChanges++);

	try {
		server.state.thread.name = "Initial task";
		await adapter.attach();
		expect(adapter.threadName).toBe("Initial task");
		server.notify("thread/name/updated", { threadId: "other", threadName: "Wrong task" });
		server.notify("thread/name/updated", { threadId: "one", threadName: "Renamed task" });
		server.state.thread.name = "Renamed task";
		await adapter.ready(0);
		expect(names).toEqual(["Initial task", "Renamed task"]);
		expect(readinessChanges).toBe(0);
		server.disconnect();
		await disconnected.promise;
		server.state.thread.name = "Changed while disconnected";
		await adapter.attach();
		expect(adapter.threadName).toBe("Changed while disconnected");
		stop();
		server.state.thread.name = "After unsubscribe";
		await adapter.ready(0);
		expect(names).toEqual(["Initial task", "Renamed task", "Changed while disconnected"]);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("clearing a thread name preserves the native connection and subsequent delivery", async () => {
	const server = fakeCodexServer();
	const disconnected: unknown[] = [];
	const adapter = CodexAdapter.forSocket("one", server.path, undefined, (error) => disconnected.push(error));
	const names: Array<string | undefined> = [];
	adapter.onNameChange((name) => names.push(name));
	let readinessChanges = 0;
	adapter.onReadinessChange(() => readinessChanges++);

	try {
		server.state.thread.name = "Named task";
		await adapter.attach();
		const initialized = server.requests.filter(({ method }) => method === "initialize").length;
		server.notify("thread/name/updated", { threadId: "one", threadName: null });
		server.state.thread.name = null;
		// A request on the same connection completes after the preceding notification is handled.
		await adapter.ready(0);
		expect(names).toEqual(["Named task", undefined]);
		expect(disconnected).toEqual([]);
		expect(readinessChanges).toBe(0);
		expect(await adapter.submit(presentation)).toMatchObject({ kind: "success" });
		server.notify("thread/name/updated", { threadId: "one", threadName: "Named again" });
		server.state.thread.name = "Named again";
		await adapter.ready(0);
		expect(adapter.threadName).toBe("Named again");
		expect(server.requests.filter(({ method }) => method === "initialize")).toHaveLength(initialized);
	} finally {
		await adapter.close();
		server.close();
	}
});

test.each(["Latest name", null])("a delayed thread snapshot cannot overwrite a newer name event: %s", async (name) => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);
	server.behaviors.set("thread/read", [{ kind: "block" }]);
	const processed = Promise.withResolvers<void>();
	adapter.onReadinessChange(() => processed.resolve());

	try {
		const attaching = adapter.attach();
		const deadline = Date.now() + 2000;

		while (!server.requests.some(({ method }) => method === "thread/read")) {
			if (Date.now() > deadline) throw new Error("Thread read was not sent");
			await Bun.sleep(5);
		}

		const read = server.requests.find(({ method }) => method === "thread/read");

		if (read?.id === undefined) throw new Error("Missing read request ID");
		server.notify("thread/name/updated", { threadId: "one", threadName: name });
		server.notify("thread/status/changed", { threadId: "one", status: server.state.thread.status });
		await processed.promise;
		server.respond(read.id, { thread: { ...server.state.thread, name: "Older snapshot" } });
		await attaching;
		expect(adapter.threadName).toBe(name ?? undefined);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("matching readiness notifications invalidate the cache and subscriptions can detach", async () => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);
	let changes = 0;
	let next = Promise.withResolvers<void>();

	const stop = adapter.onReadinessChange(() => {
		changes++;
		next.resolve();
	});

	try {
		expect(await adapter.ready()).toBe(true);
		server.state.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
		server.notify("thread/status/changed", { threadId: "one", status: server.state.thread.status });
		await next.promise;
		expect(await adapter.ready()).toBe(false);
		expect(changes).toBe(1);
		next = Promise.withResolvers<void>();
		server.state.thread.status = { type: "idle" };
		server.notify("thread/status/changed", { threadId: "other", status: server.state.thread.status });
		server.notify("thread/status/changed", { threadId: "one", status: server.state.thread.status });
		await next.promise;
		expect(changes).toBe(2);
		expect(await adapter.ready()).toBe(true);
		stop();
		const processed = Promise.withResolvers<void>();
		const finish = adapter.onReadinessChange(() => processed.resolve());
		server.notify("thread/status/changed", { threadId: "one", status: server.state.thread.status });
		await processed.promise;
		finish();
		expect(changes).toBe(2);
	} finally {
		stop();
		await adapter.close();
		server.close();
	}
});

test("attach paginates thread/list for the matching loaded thread and caches readiness", async () => {
	const server = fakeCodexServer();
	let now = 10;
	server.state.pages = [
		{ data: [], nextCursor: "1" },
		{ data: [server.state.thread], nextCursor: null },
	];

	const adapter = new CodexAdapter(
		"one",
		(notify, disconnected) => CodexRpc.connect(server.path, notify, disconnected),
		() => now,
	);

	try {
		expect(await adapter.ready()).toBe(true);
		expect(await adapter.ready()).toBe(true);
		expect(server.requests.filter((request) => request.method === "thread/list")).toHaveLength(2);
		expect(server.requests.map(({ method }) => method)).toEqual([
			"initialize",
			"initialized",
			"thread/read",
			"thread/list",
			"thread/list",
			"thread/read",
		]);
		expect(server.requests.filter((request) => request.method === "thread/read")).toHaveLength(2);
		now += READINESS_MAX_AGE_MS;
		expect(await adapter.ready()).toBe(true);
		expect(server.requests.filter((request) => request.method === "thread/read")).toHaveLength(3);
		expect(await adapter.submit(presentation)).toMatchObject({ kind: "success", turnId: expect.any(String) });
		expect(server.requests.filter((request) => request.method === "thread/read")).toHaveLength(4);
		expect(server.requests.at(-1)?.params).toEqual({
			threadId: "one",
			input: [],
			toolOutput: { name: "yello_events", namespace: "yello", output: presentation.content },
		});
	} finally {
		await adapter.close();
		server.close();
	}
});

test.each([
	["idle", [], true],
	["active", [], true],
	["active", ["waitingOnApproval"], false],
	["active", ["waitingOnUserInput"], true],
	["notLoaded", [], false],
] as const)("readiness %s with %j is %s", async (type, activeFlags, expected) => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await adapter.attach();
		server.state.thread.status = { type, activeFlags: [...activeFlags] };
		expect(await adapter.ready()).toBe(expected);
	} finally {
		await adapter.close();
		server.close();
	}
});

test.each(["0.153.3", "unknown"])("version %s is rejected before submitting", async (version) => {
	const server = fakeCodexServer();
	server.state.version = `Codex ${version}`;
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_unsupported_version", disposition: "stop" });
		expect(server.requests.some((request) => request.method === "turn/start")).toBe(false);
	} finally {
		await adapter.close();
		server.close();
	}
});

test.each(["0.153.4", "0.154.0", "1.0.0", "999.1.0"])(
	"version %s accepts tool output while idle and active without a ceiling",
	async (version) => {
		const server = fakeCodexServer();
		server.state.version = `Codex ${version}`;
		const adapter = CodexAdapter.forSocket("one", server.path);

		try {
			expect(await adapter.submit(presentation)).toMatchObject({ kind: "success" });
			server.state.thread.status = { type: "active", activeFlags: [] };
			expect(await adapter.submit(presentation)).toMatchObject({ kind: "success" });
			server.state.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
			expect(await adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
			expect(server.requests.filter(({ method }) => method === "turn/start")).toHaveLength(2);
		} finally {
			await adapter.close();
			server.close();
		}
	},
);

test("first semantic version in userAgent determines the minimum-version check", async () => {
	const server = fakeCodexServer();
	server.state.version = "prefix-v0.153.5+build (secondary 0.154.0)";
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		expect(await adapter.ready()).toBe(true);
	} finally {
		await adapter.close();
		server.close();
	}
});

test.each([
	{ canAcceptDirectInput: false },
	{ parentThreadId: "parent" },
	{ parentThreadId: "" },
	{ source: "subAgent" },
	{ source: "subAgentReview" },
	{ source: "subAgentCompact" },
	{ source: "subAgentThreadSpawn" },
	{ source: "subAgentOther" },
	{ source: { subAgent: { thread_spawn: { parent_thread_id: "parent" } } } },
])("destination metadata %j disables push", async (fields) => {
	const server = fakeCodexServer();
	Object.assign(server.state.thread, fields);
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await expect(adapter.ready()).rejects.toMatchObject({ code: "delivery_unsupported", disposition: "stop" });
	} finally {
		await adapter.close();
		server.close();
	}
});

test("an unloaded thread fails as codex_thread_unavailable with retry and starts no turn", async () => {
	const server = fakeCodexServer();
	server.state.thread.status = { type: "notLoaded" };
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await expect(adapter.attach()).rejects.toMatchObject({
			message: "The Codex thread is not loaded.",
			code: "codex_thread_unavailable",
			disposition: "retry",
		});
		expect(server.requests.map(({ method }) => method)).toEqual(["initialize", "initialized", "thread/read"]);
		expect(server.requests.some(({ method }) => method === "turn/start")).toBe(false);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("an unreadable thread fails as codex_thread_unavailable before any listing", async () => {
	const server = fakeCodexServer();
	server.state.thread.id = "another";
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_thread_unavailable" });
		expect(server.requests.filter((request) => request.method === "thread/list")).toHaveLength(0);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("a readable subagent thread that the list omits disables push, not attachment", async () => {
	const server = fakeCodexServer();
	Object.assign(server.state.thread, { parentThreadId: "parent" });
	server.state.pages = [{ data: [], nextCursor: null }];
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await expect(adapter.ready()).rejects.toMatchObject({ code: "delivery_unsupported", disposition: "stop" });
	} finally {
		await adapter.close();
		server.close();
	}
});

test("thread missing at null cursor or page bound fails as codex_thread_unavailable", async () => {
	for (const endless of [false, true]) {
		const server = fakeCodexServer();
		server.state.pages = endless
			? Array.from({ length: CODEX_THREAD_LIST_LIMIT }, (_, index) => ({ data: [], nextCursor: String(index + 1) }))
			: [{ data: [], nextCursor: null }];
		const adapter = CodexAdapter.forSocket("one", server.path);

		try {
			await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_thread_unavailable" });
			expect(server.requests.filter((request) => request.method === "thread/list")).toHaveLength(
				endless ? CODEX_THREAD_LIST_LIMIT : 1,
			);
		} finally {
			await adapter.close();
			server.close();
		}
	}
});

test.each([
	[-32001, "overloaded", "-32001", "retry"],
	[-32600, "direct app-server input is not allowed for multi-agent v2 sub-agents", "delivery_unsupported", "stop"],
	[-32600, "other invalid request", "codex_rejected", "stop"],
	[-32602, "invalid params", "codex_rejected", "stop"],
])("validated turn/start %d (%s) is a definitive rejection", async (code, message, failureCode, disposition) => {
	const server = fakeCodexServer();
	server.behaviors.set("turn/start", [{ kind: "error", code, message }]);
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		expect(await adapter.submit(presentation)).toMatchObject({
			kind: "rejected",
			failure: { code: failureCode, disposition },
		});
	} finally {
		await adapter.close();
		server.close();
	}
});

test.each([
	{ kind: "error", code: -39999, message: "unknown" },
	{ kind: "result", value: {} },
	{ kind: "raw", text: "malformed" },
	{ kind: "close" },
	{ kind: "block" },
] as const)("unproven outcome %j after write is uncertain", async (behavior) => {
	const server = fakeCodexServer();
	server.behaviors.set("turn/start", [behavior]);

	const adapter = new CodexAdapter("one", (notify, disconnected) =>
		CodexRpc.connect(server.path, notify, disconnected, 50),
	);

	try {
		expect(await adapter.submit(presentation)).toMatchObject({
			kind: "uncertain",
		});
	} finally {
		await adapter.close();
		server.close();
	}
});

test("classifyTurnStart uses numeric codes and typed write evidence, never arbitrary message text", () => {
	expect(classifyTurnStart({ kind: "error", error: new Error("-32001 overloaded") })).toMatchObject({
		kind: "uncertain",
	});
	expect(
		classifyTurnStart({
			kind: "error",
			error: new CodexRpcError(-39999, "direct app-server input is not allowed for multi-agent v2 sub-agents"),
		}),
	).toMatchObject({ kind: "uncertain" });
	expect(
		classifyTurnStart({ kind: "error", error: new CodexTransportError("closed", "codex_unavailable", false) }),
	).toMatchObject({ kind: "rejected" });
});

test.each(["thread/archived", "thread/closed"] as const)(
	"%s ignores other threads and exposes the current thread's end",
	async (method) => {
		const server = fakeCodexServer();
		const ended = Promise.withResolvers<string>();
		const adapter = CodexAdapter.forSocket("one", server.path, (reason) => ended.resolve(reason));

		try {
			await adapter.ready();
			server.notify(method, { threadId: "other" });
			await Bun.sleep(5);
			expect(adapter.ended).toBeUndefined();
			server.notify(method, { threadId: "one" });
			expect(await ended.promise).toBe(method);
			expect(adapter.ended).toBe(method);
			await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_thread_unavailable" });
		} finally {
			await adapter.close();
			server.close();
		}
	},
);

test("cancellation during a readiness read rejects definitively without writing turn/start", async () => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await adapter.attach();
		server.behaviors.set("thread/read", [{ kind: "block" }]);
		const abort = new AbortController();
		const pending = adapter.submit(presentation, { signal: abort.signal });
		await Bun.sleep(5);
		abort.abort();
		expect(await pending).toMatchObject({ kind: "rejected", failure: { code: "codex_unavailable" } });
		expect(server.requests.some((request) => request.method === "turn/start")).toBe(false);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("cancelled turn/start remains uncertain after the request was written", async () => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await adapter.attach();
		server.behaviors.set("turn/start", [{ kind: "block" }]);
		const abort = new AbortController();
		const pending = adapter.submit(presentation, { signal: abort.signal });
		await Bun.sleep(5);
		abort.abort();
		expect(await pending).toMatchObject({ kind: "uncertain" });
		expect(server.requests.some((request) => request.method === "turn/start")).toBe(true);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("thread/read overload is retryable before turn/start", async () => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await adapter.attach();
		server.behaviors.set("thread/read", [{ kind: "error", code: -32001, message: "busy" }]);
		expect(await adapter.submit(presentation)).toMatchObject({
			kind: "rejected",
			failure: { code: "-32001", disposition: "retry" },
		});
		expect(server.requests.some(({ method }) => method === "turn/start")).toBe(false);
	} finally {
		await adapter.close();
		server.close();
	}
});

test("active status without documented flags is a protocol error", async () => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);

	try {
		await adapter.attach();
		server.behaviors.set("thread/read", [
			{ kind: "result", value: { thread: { id: "one", status: { type: "active" } } } },
		]);
		await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_protocol_error" });
	} finally {
		await adapter.close();
		server.close();
	}
});

test("idle protocol failure is reported once and cannot implicitly reconnect", async () => {
	const server = fakeCodexServer();
	const ended = Promise.withResolvers<void>();
	const failures: string[] = [];

	const adapter = CodexAdapter.forSocket("one", server.path, undefined, (failure) => {
		failures.push(failure.code);
		ended.resolve();
	});

	try {
		await adapter.ready();
		server.notify("thread/status/changed", { threadId: "one", status: { type: "active" } });
		await ended.promise;
		await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_unavailable" });
		expect(await adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
		await adapter.close();
		expect(failures).toEqual(["codex_protocol_error"]);
		expect(server.requests.filter(({ method }) => method === "initialize")).toHaveLength(1);
	} finally {
		await adapter.close();
		server.close();
	}
});

for (const version of ["0.153.4", "0.154.0", "0.153.3"]) {
	test(`transient disconnect revalidates host version ${version}`, async () => {
		const server = fakeCodexServer();
		const disconnected = Promise.withResolvers<void>();
		const adapter = CodexAdapter.forSocket("one", server.path, undefined, () => disconnected.resolve());

		try {
			expect(await adapter.ready()).toBe(true);
			server.disconnect();
			await disconnected.promise;
			server.state.version = `codex-app-server/${version} (darwin)`;
			const result = await adapter.submit(presentation);
			expect(server.requests.filter(({ method }) => method === "initialize")).toHaveLength(2);

			if (version === "0.153.3") {
				expect(result).toMatchObject({
					kind: "rejected",
					failure: { code: "codex_unsupported_version", disposition: "stop" },
				});
				expect(server.requests.filter(({ method }) => method === "turn/start")).toHaveLength(0);
			} else {
				expect(result).toMatchObject({ kind: "success" });
				expect(server.requests.filter(({ method }) => method === "thread/list")).toHaveLength(2);
				expect(server.requests.filter(({ method }) => method === "turn/start")).toHaveLength(1);
			}
		} finally {
			await adapter.close();
			server.close();
		}
	});
}
