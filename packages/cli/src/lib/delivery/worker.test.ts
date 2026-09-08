import { expect, test } from "bun:test";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TICK_IDLE_MS, WORKER_LOG_LIMIT_BYTES } from "./constants";
import { deliveryContent, probeContent } from "./envelope";
import { fakeCodexServer } from "./fixtures/fake-codex-server";
import { batch, deadline, selector, transition } from "./fixtures/journal";
import { entry, runtimeFixture, until } from "./fixtures/runtime";
import { wire } from "./fixtures/stream-scenarios";
import { serveReceiver } from "./worker";

test("worker acquires its lock before loading credentials or connecting", async () => {
	const server = fakeCodexServer();
	const f = await runtimeFixture("codex", server.path);
	const lock = f.journal.acquireWorker(f.receiver.id, Date.now(), deadline());
	try {
		await expect(serveReceiver(f.receiver.id)).rejects.toMatchObject({ code: "receiver_locked" });
		expect(f.api.requests).toEqual([]);
		expect(server.requests).toEqual([]);
	} finally {
		f.journal.releaseEndpoint(f.receiver.endpoint_key, lock.owner, deadline());
		f.api.close();
		server.close();
	}
});

test("real CLI worker ingests while the fake app-server refuses and truncates its log", async () => {
	const server = fakeCodexServer();
	server.state.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
	const f = await runtimeFixture("codex", server.path);
	const logPath = join(f.configDir, "delivery", `${f.receiver.id}.log`);
	writeFileSync(logPath, "old log");
	const child = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		await until(() => f.journal.receiver(f.receiver.id, deadline()).baseline_at !== null);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await until(() => f.journal.inbox(f.receiver.id, deadline()).length === 1);
		expect(server.requests.some((request) => request.method === "turn/start")).toBe(false);
		expect(f.journal.head(f.receiver.id, deadline())?.phase).toBe("queued");
		expect(existsSync(logPath) && statSync(logPath).size === 0).toBe(true);
		writeFileSync(logPath, Buffer.alloc(WORKER_LOG_LIMIT_BYTES + 1));
		await until(() => statSync(logPath).size === 0);
		child.kill("SIGTERM");
		expect(await child.exited).toBe(0);
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
		expect(await new Response(child.stdout).text()).toBe("");
	} finally {
		child.kill();
		await child.exited;
		f.api.close();
		server.close();
	}
});

test("real CLI worker supervision cancels blocked native I/O on transition", async () => {
	const server = fakeCodexServer();
	server.behaviors.set("turn/start", [{ kind: "block" }]);
	const f = await runtimeFixture("codex", server.path);
	const child = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		await until(() => server.requests.some((request) => request.method === "turn/start"));
		f.journal.enter(
			f.receiver.context_key,
			transition(f.journal, f.receiver, "preference", { preference: "paused" }),
			deadline(),
		);
		const at = performance.now();
		expect(await child.exited).toBe(0);
		expect(performance.now() - at).toBeLessThan(TICK_IDLE_MS + 2000);
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
		expect(f.journal.connection(f.receiver.id, deadline())?.active).toBe(0);
		expect(f.journal.receiver(f.receiver.id, deadline()).failure).toBeNull();
	} finally {
		child.kill();
		await child.exited;
		f.api.close();
		server.close();
	}
});

test("real CLI worker marks delivery_unsupported and exits with owner-checked cleanup", async () => {
	const server = fakeCodexServer();
	server.state.thread.canAcceptDirectInput = false;
	const f = await runtimeFixture("codex", server.path);
	const child = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		expect(await child.exited).toBe(0);
		expect(f.journal.receiver(f.receiver.id, deadline())).toMatchObject({
			push_unsupported: 1,
			failure: { code: "codex_push_unsupported", subsystem: "push" },
		});
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
	} finally {
		child.kill();
		await child.exited;
		f.api.close();
		server.close();
	}
});

test("real CLI worker exits when the thread is archived", async () => {
	const server = fakeCodexServer();
	const f = await runtimeFixture("codex", server.path);
	const child = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		await until(() => server.requests.some((request) => request.method === "turn/start"));
		server.notify("thread/archived", { threadId: "one" });
		expect(await child.exited).toBe(0);
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
	} finally {
		child.kill();
		await child.exited;
		f.api.close();
		server.close();
	}
});

test("worker exits after WORKER_ORPHAN_MS with a missing socket", async () => {
	const { spyOn } = await import("bun:test");
	const { WORKER_ORPHAN_MS } = await import("./constants");
	const f = await runtimeFixture("codex");
	const run = serveReceiver(f.receiver.id);
	let clock: ReturnType<typeof spyOn> | undefined;
	try {
		await until(() => f.journal.receiver(f.receiver.id, deadline()).failure?.code === "codex_unavailable");
		const now = Date.now();
		clock = spyOn(Date, "now").mockReturnValue(now + WORKER_ORPHAN_MS);
		await run;
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
	} finally {
		clock?.mockRestore();
		f.api.close();
	}
});

test("real worker sends the complete successful carrier for its durable offered message", async () => {
	const server = fakeCodexServer();
	const f = await runtimeFixture("codex", server.path);
	const child = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		await until(() => server.requests.some((r) => r.method === "turn/start"));
		const connection = f.journal.connection(f.receiver.id, deadline());
		if (!connection) throw new Error("No connection");
		expect(server.requests.find((r) => r.method === "turn/start")).toEqual({
			id: expect.any(Number),
			method: "turn/start",
			params: {
				threadId: "one",
				input: [],
				toolOutput: {
					name: "yello_events",
					namespace: "yello",
					output: probeContent(f.receiver.id, f.receiver.assignment_revision, connection.generation),
				},
			},
		});
		f.journal.ack(
			{ ...selector(f.receiver, `probe-${connection.generation}`), connectionGeneration: connection.generation },
			Date.now(),
			deadline(),
		);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await until(() => server.requests.filter((r) => r.method === "turn/start").length === 2);
		await until(() => Boolean(f.journal.head(f.receiver.id, deadline())?.offer?.turnId));
		const head = f.journal.head(f.receiver.id, deadline());
		if (!head) throw new Error("No message");
		expect(head).toMatchObject({
			phase: "offered",
			offers: 1,
			offer: { via: "codex", connectionGeneration: connection.generation },
		});
		const message = server.requests.filter((r) => r.method === "turn/start")[1];
		expect(message).toEqual({
			id: expect.any(Number),
			method: "turn/start",
			params: {
				threadId: "one",
				input: [],
				toolOutput: {
					name: "yello_events",
					namespace: "yello",
					output: deliveryContent({ ...head, offers: 0 }, f.receiver),
				},
			},
		});
		expect(head.offer?.turnId).toBe(`turn-${message?.id}`);
	} finally {
		child.kill("SIGTERM");
		await child.exited;
		f.api.close();
		server.close();
	}
});

test("real worker supervision cancels a blocked message presentation", async () => {
	const server = fakeCodexServer();
	const f = await runtimeFixture("codex", server.path);
	const child = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		await until(() => server.requests.some((r) => r.method === "turn/start"));
		const connection = f.journal.connection(f.receiver.id, deadline());
		if (!connection) throw new Error("No connection");
		f.journal.ack(
			{ ...selector(f.receiver, `probe-${connection.generation}`), connectionGeneration: connection.generation },
			Date.now(),
			deadline(),
		);
		server.behaviors.set("turn/start", [{ kind: "block" }]);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await until(() => server.requests.filter((r) => r.method === "turn/start").length === 2);
		const before = f.journal.head(f.receiver.id, deadline());
		f.journal.enter(
			f.receiver.context_key,
			transition(f.journal, f.receiver, "preference", { preference: "paused" }),
			deadline(),
		);
		const at = performance.now();
		expect(await child.exited).toBe(0);
		expect(performance.now() - at).toBeLessThan(TICK_IDLE_MS + 2000);
		expect(f.journal.head(f.receiver.id, deadline())).toEqual(before);
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
	} finally {
		child.kill();
		await child.exited;
		f.api.close();
		server.close();
	}
});

test("killing a worker mid-ingest preserves committed progress and restart reclaims its owner", async () => {
	const server = fakeCodexServer();
	server.state.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
	const f = await runtimeFixture("codex", server.path);
	const children = [];
	try {
		const first = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
			env: f.env,
			stdout: "pipe",
			stderr: "pipe",
		});
		children.push(first);
		await until(() => f.journal.receiver(f.receiver.id, deadline()).baseline_at !== null);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await until(() => f.journal.inbox(f.receiver.id, deadline()).length === 1);
		const owner = f.journal.endpointLock(f.receiver.endpoint_key, deadline())?.owner;
		const committed = f.journal.inbox(f.receiver.id, deadline());
		for (const stream of f.streams) stream.send('event: batch\ndata: {"type":"batch","batch":');
		first.kill("SIGKILL");
		await first.exited;
		expect(f.journal.inbox(f.receiver.id, deadline())).toEqual(committed);
		const count = f.streams.length;
		const scanBefore = f.journal.receiver(f.receiver.id, deadline()).scan_at;
		const second = Bun.spawn([process.execPath, entry, "delivery", "run", "--receiver", f.receiver.id], {
			env: f.env,
			stdout: "pipe",
			stderr: "pipe",
		});
		children.push(second);
		// The handshake never records, so scan_at only advances once the live subscription's hello lands.
		await until(
			() =>
				f.journal.endpointLock(f.receiver.endpoint_key, deadline())?.owner !== owner &&
				f.streams.length > count &&
				(f.journal.receiver(f.receiver.id, deadline()).scan_at ?? 0) > (scanBefore ?? 0),
		);
		for (const stream of f.streams.slice(count)) stream.send(wire([{ type: "batch", batch: batch(1) }]));
		await until(() => f.journal.inbox(f.receiver.id, deadline()).length === 2);
		expect(f.journal.checkpoints(f.receiver.id, deadline()).checkpoints[0]?.position).toBe("2");
		expect(f.journal.receipts(f.receiver.id, deadline())).toEqual([]);
	} finally {
		for (const child of children) {
			child.kill("SIGTERM");
			await child.exited;
		}
		f.api.close();
		server.close();
	}
});
