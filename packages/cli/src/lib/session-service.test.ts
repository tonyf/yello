import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireLoginLease } from "./agent-storage";
import { changeChatRoute } from "./chat-routing";
import { CATCH_UP_STOP_MAX_MS, TRANSITION_STALE_MS } from "./delivery/constants";
import { fakeYelloApi } from "./delivery/fixtures/fake-yello-api";
import {
	attempt,
	baseline,
	chatId,
	deadline,
	enqueue,
	generation,
	identityId,
	runtimeId,
	selected,
	transition,
} from "./delivery/fixtures/journal";
import { authorize, lifecycleFixture, spawnEndpointOwner } from "./delivery/fixtures/lifecycle";
import { controlledStream, wire } from "./delivery/fixtures/stream-scenarios";
import { changeReceiverPreference, selectSession, sessionStatus } from "./session-service";

test("agent use loads credentials only on the current server and explicit contexts remain manual", async () => {
	const f = lifecycleFixture("explicit:script");
	await authorize(f.storage);
	await expect(selectSession("owner/agent", { receive: "auto" })).rejects.toMatchObject({ code: "receiver_manual" });
	const view = await selectSession("owner/agent");
	expect(view).toEqual({
		context: { key: "explicit:script", harness: "standalone", source: "environment" },
		assignment: {
			serverUrl: f.serverUrl,
			identityId: "identity-a",
			handle: "owner/agent",
			revision: expect.any(String),
			preference: "manual",
			state: "active",
		},
		warnings: [],
	});
	expect(f.journal.statusInputs(deadline())).toEqual([]);
	expect(f.journal.routes(f.serverUrl, "identity-a", deadline())).toEqual({ default: null, routes: [] });
	process.env.YELLO_SERVER_URL = "https://another.test";
	await expect(selectSession("owner/agent")).rejects.toMatchObject({ code: "unknown_identity" });
});

test("Codex socket flag wins over persisted and default control socket discovery", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage);
	await selectSession("owner/agent", { receive: "paused" });
	expect(f.journal.statusInputs(deadline())[0]?.receiver.endpoint).toEqual({
		harness: "codex",
		threadId: "one",
		socketPath: null,
	});
	const directory = join(f.configDir, "codex", "app-server-control");
	mkdirSync(directory, { recursive: true });
	const path = join(directory, "app-server-control.sock");
	writeFileSync(path, "");
	await selectSession("owner/agent");
	expect(f.journal.statusInputs(deadline())[0]?.receiver.endpoint).toEqual({
		harness: "codex",
		threadId: "one",
		socketPath: realpathSync(path),
	});
	const persisted = join(f.configDir, "persisted.sock");
	await selectSession("owner/agent", { socket: persisted });
	await selectSession("owner/agent");
	expect(f.journal.statusInputs(deadline())[0]?.receiver.endpoint).toMatchObject({
		socketPath: join(realpathSync(f.configDir), "persisted.sock"),
	});
	const flag = join(f.configDir, "flag.sock");
	await selectSession("owner/agent", { socket: flag });
	expect(f.journal.statusInputs(deadline())[0]?.receiver.endpoint).toMatchObject({
		socketPath: join(realpathSync(f.configDir), "flag.sock"),
	});
});

test("no-difference short circuit and handle refresh preserve revision, epoch, and failure", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage);
	const first = await selectSession("owner/agent", { receive: "paused" });
	const id = first.receiver?.id;
	if (!id) throw new Error("Expected receiver");
	const before = f.journal.receiver(id, deadline());
	expect(await selectSession("owner/agent")).toEqual(first);
	f.storage.setIdentity("owner/renamed", "runtime-a", f.serverUrl, { profileId: "identity-a", kind: "ephemeral" });
	expect((await selectSession("owner/renamed")).assignment).toMatchObject({
		handle: "owner/renamed",
		revision: first.assignment?.revision,
	});
	expect(f.journal.receiver(id, deadline())).toEqual({ ...before, handle: "owner/renamed" });
	await expect(selectSession("owner/renamed", { replay: true })).rejects.toMatchObject({
		code: "replay_requires_new_receiver",
	});
});

test("post-finalize baseline commits initialized under maintenance lock and stops before later batches", async () => {
	const f = lifecycleFixture();
	const api = await fakeYelloApi(f.configDir, identityId, runtimeId);
	process.env.YELLO_SERVER_URL = api.serverUrl;
	api.storage.setIdentity("owner/agent", runtimeId, api.serverUrl, { profileId: identityId, kind: "ephemeral" });
	api.responses.push(() => {
		const input = f.journal.statusInputs(deadline())[0];
		expect(input?.assignment?.state).toBe("active");
		expect(input?.lock?.role).toBe("maintenance");
		return controlledStream(
			wire([
				{ type: "hello", identityId, runtimeId },
				{ type: "source", source: { chatId, generation, position: "7" } },
				{ type: "initialized" },
			]),
		).response;
	});
	try {
		const result = await selectSession("owner/agent");
		const id = result.receiver?.id;
		if (!id) throw new Error("Expected receiver");
		expect(f.journal.receiver(id, deadline()).baseline_at).not.toBeNull();
		expect(f.journal.checkpoints(id, deadline()).checkpoints).toEqual([{ chatId, generation, position: "7" }]);
		expect(api.requests).toHaveLength(1);
		expect(result.receiver?.state).toBe("needs_setup");
		expect(f.journal.endpointLock(f.journal.receiver(id, deadline()).endpoint_key, deadline())).toBeNull();
	} finally {
		api.close();
	}
});

const baselineSchedulingSlackMs = 1000;

test("baseline is bounded by CATCH_UP_STOP_MAX_MS and retains retryable failure for the owner", async () => {
	const f = lifecycleFixture();
	const api = await fakeYelloApi(f.configDir, identityId, runtimeId);
	process.env.YELLO_SERVER_URL = api.serverUrl;
	api.storage.setIdentity("owner/agent", runtimeId, api.serverUrl, { profileId: identityId, kind: "ephemeral" });
	api.responses.push(() => controlledStream().response);
	const start = performance.now();
	try {
		const result = await selectSession("owner/agent");
		expect(performance.now() - start).toBeLessThan(CATCH_UP_STOP_MAX_MS + baselineSchedulingSlackMs);
		expect(result.receiver).toMatchObject({ enabled: true, state: "needs_attention", code: "request_timeout" });
	} finally {
		api.close();
	}
});

test("status never finalizes a stale transition and a mutating routing command does", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const t = {
		...transition(f.journal, r, "runtime", { runtimeId: "replacement" }),
		startedAt: Date.now() - TRANSITION_STALE_MS - 1,
	};
	f.journal.enter(r.context_key, t, deadline());
	const before = f.journal.assignment(r.context_key, deadline());
	expect(sessionStatus().receiver).toMatchObject({ state: "pending", pending: { transitionId: t.id } });
	expect(f.journal.assignment(r.context_key, deadline())).toEqual(before);
	expect(changeChatRoute({ kind: "claim", chat: chatId })).toMatchObject({ changed: true });
	expect(f.journal.assignment(r.context_key, deadline())).toMatchObject({
		state: "active",
		runtime_id: "replacement",
	});
});

test("disable during pending transition preserves its CAS id and updates its persisted preference", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const t = { ...transition(f.journal, r, "runtime", { runtimeId: "replacement" }), startedAt: Date.now() };
	f.journal.enter(r.context_key, t, deadline());
	expect(await changeReceiverPreference(r.id, "paused")).toMatchObject({ state: "pending", enabled: false });
	expect(f.journal.assignment(r.context_key, deadline())).toMatchObject({
		state: "transitioning",
		transition: { id: t.id, sourceRevision: t.sourceRevision, target: { preference: "paused" } },
	});
	await expect(changeReceiverPreference(r.id, "auto")).rejects.toMatchObject({ code: "identity_switch_pending" });
});

test("resume always clears failure and bumps epoch while disable always transitions and retains offers", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	f.journal.reserve({ receiverId: r.id, fences: a, via: "hook" }, 100, deadline());
	f.journal.failure(
		r.id,
		a,
		{ code: "old", message: "old", at: 1, subsystem: "ingest", endpointEpoch: r.endpoint_epoch },
		false,
		deadline(),
	);
	f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	const head = f.journal.head(r.id, deadline());
	for (const preference of ["auto", "auto", "paused", "paused"] as const) {
		const before = f.journal.receiver(r.id, deadline());
		await changeReceiverPreference(r.id, preference);
		const after = f.journal.receiver(r.id, deadline());
		expect(after.endpoint_epoch).toBeGreaterThan(before.endpoint_epoch);
		expect(after.assignment_revision).toBe(r.assignment_revision);
		expect(f.journal.head(r.id, deadline())).toEqual(head);
		if (preference === "auto") expect(after.failure).toBeNull();
	}
});

test("server URL change is an identity transition and keeps the old server's rows", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage);
	const first = await selectSession("owner/agent", { receive: "paused" });
	await authorize(f.storage, "owner/agent", "identity-a", "runtime-b", "https://new.test");
	process.env.YELLO_SERVER_URL = "https://new.test";
	const entered: string[] = [];
	const { Journal } = await import("./delivery/journal");
	const enter = Journal.prototype.enter;
	const spy = spyOn(Journal.prototype, "enter").mockImplementation(function (
		this: InstanceType<typeof Journal>,
		context,
		t,
		d,
	) {
		entered.push(t.kind);
		return enter.call(this, context, t, d);
	});
	try {
		const second = await selectSession("owner/agent");
		expect(entered).toEqual(["identity"]);
		expect(second.assignment?.serverUrl).toBe("https://new.test");
		expect(second.receiver?.id).not.toBe(first.receiver?.id);
		expect(f.journal.statusInputs(deadline())).toHaveLength(2);
	} finally {
		spy.mockRestore();
	}
});

test("agent status warns about server mismatch and does not write Claude configuration", () => {
	const f = lifecycleFixture("claude:one");
	selected(f.journal, "claude:one", { endpoint: { harness: "claude", sessionId: "one" } });
	process.env.YELLO_SERVER_URL = "https://other.test";
	const status = sessionStatus();
	expect(status.warnings[0]).toContain("YELLO_SERVER_URL selects https://other.test.");
	expect(status.warnings[0]).toContain(f.serverUrl);
	expect(status.resumeCommand).toContain("--dangerously-load-development-channels");
	expect(existsSync(join(f.configDir, "delivery", "claude", "one.json"))).toBe(false);
});

test("Claude use writes config pinned only to YELLO_CONFIG_DIR", async () => {
	const f = lifecycleFixture("claude:one");
	await authorize(f.storage);
	await selectSession("owner/agent", { receive: "paused" });
	const config = JSON.parse(readFileSync(join(f.configDir, "delivery", "claude", "one.json"), "utf8"));
	expect(config.mcpServers.yello.env).toEqual({ YELLO_CONFIG_DIR: f.configDir });
	expect(config.mcpServers.yello.args.slice(-2)).toEqual(["hook", "channel"]);
});

test("agent use holds the identity's login lease and releases it on every path", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage);
	const release = acquireLoginLease("identity:owner/agent", f.serverUrl);
	await expect(selectSession("owner/agent")).rejects.toMatchObject({ code: "login_in_progress" });
	release();
	await expect(selectSession("missing/agent")).rejects.toMatchObject({ code: "unknown_identity" });
	expect((await selectSession("owner/agent", { receive: "paused" })).assignment?.handle).toBe("owner/agent");
	acquireLoginLease("identity:owner/agent", f.serverUrl)();
});

test("no-difference reselection restores a missing Claude channel configuration", async () => {
	const f = lifecycleFixture("claude:one");
	await authorize(f.storage);
	const first = await selectSession("owner/agent", { receive: "paused" });
	const config = join(f.configDir, "delivery", "claude", "one.json");
	rmSync(config);
	expect(await selectSession("owner/agent")).toEqual(first);
	expect(existsSync(config)).toBe(true);
});

test("agent use classifies endpoint and runtime changes and refuses manual while a batch is offered", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage);
	const first = await selectSession("owner/agent", { receive: "paused" });
	const id = first.receiver?.id;
	if (!id) throw new Error("Expected receiver");
	const endpoint = await selectSession("owner/agent", { socket: join(f.configDir, "new.sock") });
	expect(endpoint.assignment?.revision).not.toBe(first.assignment?.revision);
	expect(endpoint.receiver?.id).toBe(id);
	await authorize(f.storage, "owner/agent", "identity-a", "new-runtime");
	const runtime = await selectSession("owner/agent");
	expect(runtime.assignment?.revision).not.toBe(endpoint.assignment?.revision);
	expect(f.journal.receiver(id, deadline()).runtime_id).toBe("new-runtime");
	// Hook-shaped offered rows remain an entry precondition even on a paused receiver.
	const r = f.journal.receiver(id, deadline());
	f.raw.query("INSERT INTO inbox VALUES (?, 'offered', 1, ?, ?, '0', '1', 'digest', ?, 'offered', 1, ?, 1)").run(
		id,
		chatId,
		generation,
		JSON.stringify({
			source: { chatId, generation },
			start: "0",
			end: "1",
			tail: "1",
			messages: [
				{
					position: "0",
					messageId: "message",
					fromAgentId: identityId,
					toAgentId: identityId,
					createdAt: generation,
				},
			],
		}),
		JSON.stringify({
			offerId: "offer",
			via: "hook",
			at: 1,
			assignmentRevision: r.assignment_revision,
			endpointEpoch: r.endpoint_epoch,
			routeRevision: r.route_revision,
		}),
	);
	await expect(selectSession("owner/agent", { receive: "manual" })).rejects.toMatchObject({
		code: "receiver_batch_pending",
	});
});

test("delivery resume reports endpoint_busy again with the exact effective preference", async () => {
	const f = lifecycleFixture();
	const first = selected(f.journal);
	const second = selected(f.journal, "codex:two", { endpoint: first.endpoint });
	process.env.CODEX_THREAD_ID = "two";
	expect(await changeReceiverPreference(second.id, "auto")).toMatchObject({
		id: second.id,
		state: "offline",
		preference: "paused",
		enabled: false,
		code: "endpoint_busy",
	});
});

test("baseline SQLite recording respects the catch-up deadline and releases maintenance ownership", async () => {
	const f = lifecycleFixture();
	const api = await fakeYelloApi(f.configDir, identityId, runtimeId);
	process.env.YELLO_SERVER_URL = api.serverUrl;
	api.storage.setIdentity("owner/agent", runtimeId, api.serverUrl, { profileId: identityId, kind: "ephemeral" });
	const writerHoldMs = CATCH_UP_STOP_MAX_MS + 200;
	const schedulingSlackMs = 1000;
	let writer: ReturnType<typeof Bun.spawn> | undefined;
	let failedRecordAt = 0;
	const { Journal } = await import("./delivery/journal");
	const record = Journal.prototype.record;
	const spy = spyOn(Journal.prototype, "record").mockImplementation(function (
		this: InstanceType<typeof Journal>,
		...args: Parameters<InstanceType<typeof Journal>["record"]>
	) {
		try {
			return record.apply(this, args);
		} catch (error) {
			failedRecordAt = performance.now();
			throw error;
		}
	});
	api.responses.push(
		() =>
			new Response(
				new ReadableStream<Uint8Array>({
					async start(controller) {
						const child = Bun.spawn(
							[
								process.execPath,
								"-e",
								`
    import { Database } from "bun:sqlite";
    const db = new Database(${JSON.stringify(join(f.configDir, "delivery", "journal.sqlite"))});
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("locked\\n");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, ${writerHoldMs});
   `,
							],
							{ stdout: "pipe", stderr: "pipe" },
						);
						writer = child;
						const reader = child.stdout.getReader();
						await reader.read();
						reader.releaseLock();
						controller.enqueue(
							new TextEncoder().encode(
								wire([{ type: "hello", identityId, runtimeId }, { type: "initialized" }]),
							),
						);
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			),
	);
	const start = performance.now();
	try {
		const result = await selectSession("owner/agent");
		expect(failedRecordAt - start).toBeGreaterThan(CATCH_UP_STOP_MAX_MS / 2);
		expect(failedRecordAt - start).toBeLessThan(CATCH_UP_STOP_MAX_MS + schedulingSlackMs);
		expect(performance.now() - start).toBeLessThan(writerHoldMs + schedulingSlackMs);
		expect(result.receiver).toMatchObject({ enabled: true, state: "needs_attention", code: "journal_busy" });
		const input = f.journal.statusInputs(deadline())[0];
		expect(input?.receiver.failure?.code).toBe("journal_busy");
		expect(input?.receiver.baseline_at).toBeNull();
		expect(input?.lock).toBeNull();
	} finally {
		spy.mockRestore();
		writer?.kill("SIGKILL");
		await writer?.exited;
		api.close();
	}
});

test.each([
	"paused",
	"disabled",
	"pending",
	"replaced",
	"push_unsupported",
	"socket_missing",
] as const)("worker launch rechecks %s eligibility after asynchronous baseline work", async (change) => {
	const f = lifecycleFixture();
	const api = await fakeYelloApi(f.configDir, identityId, runtimeId);
	process.env.YELLO_SERVER_URL = api.serverUrl;
	api.storage.setIdentity("owner/agent", runtimeId, api.serverUrl, { profileId: identityId, kind: "ephemeral" });
	const socket = join(f.configDir, "control.sock");
	writeFileSync(socket, "");
	const { Journal } = await import("./delivery/journal");
	const record = Journal.prototype.record;
	let changed = false;
	const spy = spyOn(Journal.prototype, "record").mockImplementation(function (
		this: InstanceType<typeof Journal>,
		...args: Parameters<InstanceType<typeof Journal>["record"]>
	) {
		const result = record.apply(this, args);
		if (args[2].type !== "initialized") return result;
		changed = true;
		const receiver = this.receiver(args[0], deadline());
		switch (change) {
			case "paused":
				f.raw.query("UPDATE assignment SET preference='paused'").run();
				break;
			case "disabled":
				f.raw.query("UPDATE receiver SET enabled=0").run();
				break;
			case "pending":
				this.enter(
					receiver.context_key,
					transition(this, receiver, "runtime", { runtimeId: "replacement" }),
					deadline(),
				);
				break;
			case "replaced":
				f.raw.query("UPDATE assignment SET receiver_id=NULL,revision='replacement'").run();
				break;
			case "push_unsupported":
				f.raw.query("UPDATE receiver SET push_unsupported=1").run();
				break;
			case "socket_missing":
				rmSync(socket);
				break;
		}
		return result;
	});
	const argv = process.argv[1];
	process.argv[1] = join(import.meta.dir, "../index.ts");
	try {
		await selectSession("owner/agent", { socket });
		expect(changed).toBe(true);
		const input = f.journal.statusInputs(deadline())[0];
		expect(input?.receiver.baseline_at).not.toBeNull();
		expect(input?.lock).toBeNull();
		expect(existsSync(join(f.configDir, "delivery", `${input?.receiver.id}.log`))).toBe(false);
	} finally {
		spy.mockRestore();
		if (argv !== undefined) process.argv[1] = argv;
		api.close();
	}
});

test("server change refuses an offered head, then stops a live worker and preserves the old-server queue", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage, "owner/agent", identityId, runtimeId);
	const r = selected(f.journal, f.context);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	const batch = f.journal.head(r.id, deadline());
	f.journal.reserve({ receiverId: r.id, fences: a, via: "hook" }, Date.now(), deadline());
	f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	const offered = f.journal.head(r.id, deadline());
	await authorize(f.storage, "owner/agent", identityId, "runtime-b", "https://new.test");
	process.env.YELLO_SERVER_URL = "https://new.test";
	const child = await spawnEndpointOwner(f.configDir, r, "worker");
	const signals: string[] = [];
	const kill = process.kill;
	const spy = spyOn(process, "kill").mockImplementation((pid, signal) => {
		if (pid === child.pid && signal !== 0) signals.push(String(signal));
		return kill(pid, signal);
	});
	try {
		await expect(selectSession("owner/agent", { receive: "paused" })).rejects.toMatchObject({
			code: "receiver_batch_pending",
		});
		expect(signals).toEqual([]);
		expect(f.journal.assignment(r.context_key, deadline())).toMatchObject({
			state: "active",
			server_url: f.serverUrl,
		});
		expect(f.journal.head(r.id, deadline())).toEqual(offered);
		f.raw.query("UPDATE inbox SET phase='queued',offer=NULL WHERE receiver_id=?").run(r.id);
		const queued = f.journal.head(r.id, deadline());
		const result = await selectSession("owner/agent", { receive: "paused" });
		expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
		expect(result.assignment).toMatchObject({ state: "active", serverUrl: "https://new.test" });
		expect(result.receiver?.id).not.toBe(r.id);
		expect(f.journal.receiver(r.id, deadline())).toMatchObject({ server_url: f.serverUrl, enabled: 0 });
		expect(f.journal.head(r.id, deadline())).toEqual(queued);
		expect(f.journal.head(r.id, deadline())?.id).toBe(batch?.id);
		expect(f.journal.checkpoints(r.id, deadline()).checkpoints).toHaveLength(1);
	} finally {
		spy.mockRestore();
		child.kill("SIGKILL");
		await child.exited;
	}
});

for (const role of ["worker", "channel", "maintenance"] as const) {
	test(`${role} winning the post-finalize baseline race is accepted only for an eligible delivery owner`, async () => {
		const { startAssignedReceiver } = await import("./session-service");
		const f = lifecycleFixture(role === "channel" ? "claude:one" : "codex:one");
		const r = selected(
			f.journal,
			f.context,
			role === "channel" ? { endpoint: { harness: "claude", sessionId: "one" } } : {},
		);
		const { processIdentity } = await import("./delivery/process-identity");
		const processStart = processIdentity(process.pid);
		if (!processStart) throw new Error("Missing process identity");
		const binding = f.journal.registerBinding(
			{ pid: process.pid, processStart, contextKey: f.context, hookStart: "1" },
			Date.now(),
			deadline(),
		);
		if (!binding) throw new Error("Missing binding");
		const lock =
			role === "channel"
				? f.journal.acquireEndpoint(r.id, r.assignment_revision, role, Date.now(), deadline(), {
						binding: { pid: process.pid, processStart },
						bindingRevision: binding.binding_revision,
					})
				: f.journal.acquireEndpoint(r.id, r.assignment_revision, role, Date.now(), deadline());
		try {
			const startup = startAssignedReceiver(f.journal, r.id, deadline(), true);
			if (role === "maintenance") await expect(startup).rejects.toMatchObject({ code: "receiver_locked" });
			else await startup;
			expect(f.journal.endpointLock(r.endpoint_key, deadline())?.owner).toBe(lock.owner);
		} finally {
			f.journal.releaseEndpoint(r.endpoint_key, lock.owner, deadline());
		}
	});
}

test("subagent agent use then claim delivers two SubagentStop continuations in one scenario", async () => {
	const { turnBoundary } = await import("./delivery/turn-boundary");
	const { selector } = await import("./delivery/fixtures/journal");
	const f = lifecycleFixture("codex:child");
	const api = await fakeYelloApi(f.configDir, identityId, runtimeId);
	process.env.YELLO_SERVER_URL = api.serverUrl;
	f.storage.setIdentity("owner/agent", runtimeId, api.serverUrl, { profileId: identityId, kind: "ephemeral" });
	api.responses.push(
		() =>
			controlledStream(
				wire([
					{ type: "hello", identityId, runtimeId },
					{ type: "source", source: { chatId, generation, position: "0" } },
					{ type: "initialized" },
				]),
			).response,
	);
	try {
		const view = await selectSession("owner/agent");
		if (!view.receiver) throw new Error("Missing child receiver");
		expect(changeChatRoute({ kind: "claim", chat: chatId }).changed).toBe(true);
		const r = f.journal.receiver(view.receiver.id, deadline());
		const a = attempt(f.journal, r);
		enqueue(f.journal, r, a, 0);
		enqueue(f.journal, r, a, 1);
		for (const active of [false, true]) {
			const input = {
				hook_event_name: "SubagentStop" as const,
				session_id: "parent",
				agent_id: "child",
				stop_hook_active: active,
			};
			expect(await turnBoundary(f.journal, "codex", input, deadline())).toMatchObject({ decision: "block" });
			expect(await turnBoundary(f.journal, "codex", { ...input, stop_hook_active: true }, deadline())).toEqual({});
			const head = f.journal.head(r.id, deadline());
			if (!head) throw new Error("Missing offered batch");
			f.journal.ack(selector(r, head.id), Date.now(), deadline());
		}
		expect(f.journal.receipts(r.id, deadline())).toHaveLength(2);
		expect(f.journal.continuation(r.context_key, deadline())?.blocks).toBe(2);
	} finally {
		api.close();
	}
});
