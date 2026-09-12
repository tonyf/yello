import { expect, test } from "bun:test";
import { relative } from "node:path";
import { CodexRpc } from "./codex-rpc";
import { CODEX_MAX_MESSAGE_BYTES } from "./constants";
import { fakeCodexServer } from "./fixtures/fake-codex-server";

test("Unix WebSocket transport initializes and sends monotonic request IDs without an extra version field", async () => {
	const server = fakeCodexServer();

	const rpc = await CodexRpc.connect(
		server.path,
		() => {},
		() => {},
	);

	try {
		expect(rpc.serverVersion).toBe("0.153.4");
		await rpc.request("thread/read", { threadId: "one", includeTurns: false });
		await rpc.request("thread/read", { threadId: "one", includeTurns: false });
		expect(server.requests.map((request) => request.method)).toEqual([
			"initialize",
			"initialized",
			"thread/read",
			"thread/read",
		]);
		expect(server.requests.map((request) => request.id)).toEqual([1, undefined, 2, 3]);
		expect(server.requests[0]).toEqual({
			id: 1,
			method: "initialize",
			params: {
				clientInfo: { name: "yello", title: "Yello", version: expect.any(String) },
				capabilities: { experimentalApi: true },
			},
		});
	} finally {
		rpc.close();
		server.close();
	}
});

test.each([
	{ name: "missing turn ID", behavior: { kind: "result", value: { turn: { status: "inProgress" } } } },
	{ name: "malformed error", behavior: { kind: "raw", text: '{"id":2,"error":{"code":"-32001","message":"bad"}}' } },
	{ name: "oversized message", behavior: { kind: "raw", text: "x".repeat(CODEX_MAX_MESSAGE_BYTES + 1) } },
	{ name: "invalid JSON", behavior: { kind: "raw", text: "broken" } },
] as const)("RPC rejects $name as a protocol error", async ({ behavior }) => {
	const server = fakeCodexServer();

	const rpc = await CodexRpc.connect(
		server.path,
		() => {},
		() => {},
	);

	server.behaviors.set("turn/start", [behavior]);

	try {
		await expect(
			rpc.request("turn/start", {
				threadId: "one",
				input: [],
				toolOutput: { name: "yello_events", namespace: "yello", output: "content" },
			}),
		).rejects.toMatchObject({ code: "codex_protocol_error", written: true });
	} finally {
		rpc.close();
		server.close();
	}
});

test("RPC timeout and abort settle pending calls while server requests stay unanswered", async () => {
	const server = fakeCodexServer();
	let notifications = 0;

	const rpc = await CodexRpc.connect(
		server.path,
		() => {
			notifications++;
		},
		() => {},
		50,
	);

	try {
		server.notify("item/commandExecution/requestApproval", { threadId: "one" }, 400);
		server.behaviors.set("thread/read", [{ kind: "block" }, { kind: "block" }]);
		await expect(rpc.request("thread/read", { threadId: "one", includeTurns: false })).rejects.toMatchObject({
			code: "request_timeout",
			written: true,
		});
		expect(notifications).toBe(0);
		const abort = new AbortController();
		const pending = rpc.request("thread/read", { threadId: "one", includeTurns: false }, { signal: abort.signal });
		abort.abort();
		await expect(pending).rejects.toMatchObject({ code: "codex_unavailable", written: true });
		expect(server.requests.every((request) => request.method !== undefined)).toBe(true);
	} finally {
		rpc.close();
		server.close();
	}
});

test("valid method errors retain numeric code and message", async () => {
	const server = fakeCodexServer();

	const rpc = await CodexRpc.connect(
		server.path,
		() => {},
		() => {},
	);

	server.behaviors.set("turn/start", [{ kind: "error", code: -32001, message: "overloaded" }]);

	try {
		await expect(
			rpc.request("turn/start", {
				threadId: "one",
				input: [],
				toolOutput: { name: "yello_events", namespace: "yello", output: "content" },
			}),
		).rejects.toMatchObject({ rpcCode: -32001, message: "overloaded" });
	} finally {
		rpc.close();
		server.close();
	}
});

test("string-ID server approvals are ignored without breaking the connection", async () => {
	const server = fakeCodexServer();

	const rpc = await CodexRpc.connect(
		server.path,
		() => {},
		() => {},
	);

	try {
		server.notify("item/commandExecution/requestApproval", { threadId: "one" }, "approval-id");
		expect(await rpc.request("thread/read", { threadId: "one", includeTurns: false })).toHaveProperty(
			"thread.id",
			"one",
		);
	} finally {
		rpc.close();
		server.close();
	}
});

test("request deadline bounds RPC and an expired deadline prevents a write", async () => {
	const server = fakeCodexServer();

	const rpc = await CodexRpc.connect(
		server.path,
		() => {},
		() => {},
	);

	try {
		const count = server.requests.length;
		await expect(
			rpc.request("thread/read", { threadId: "one", includeTurns: false }, { deadline: performance.now() - 1 }),
		).rejects.toMatchObject({ code: "request_timeout", written: false });
		expect(server.requests).toHaveLength(count);
		server.behaviors.set("thread/read", [{ kind: "block" }]);
		await expect(
			rpc.request("thread/read", { threadId: "one", includeTurns: false }, { deadline: performance.now() + 10 }),
		).rejects.toMatchObject({ code: "request_timeout", written: true });
	} finally {
		rpc.close();
		server.close();
	}
});

test("relative socket paths resolve from the caller directory before aliasing", async () => {
	const server = fakeCodexServer();

	const rpc = await CodexRpc.connect(
		relative(process.cwd(), server.path),
		() => {},
		() => {},
	);

	try {
		expect(rpc.serverVersion).toBe("0.153.4");
		expect(await rpc.request("thread/read", { threadId: "one", includeTurns: false })).toHaveProperty(
			"thread.id",
			"one",
		);
	} finally {
		rpc.close();
		server.close();
	}
});
