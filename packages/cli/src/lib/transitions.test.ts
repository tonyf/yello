import { expect, spyOn, test } from "bun:test";
import {
	CHANNEL_STOP_WAIT_MS,
	SESSION_COMMAND_BUDGET_MS,
	TICK_IDLE_MS,
	TRANSITION_STALE_MS,
	WORKER_STOP_WAIT_MS,
} from "./delivery/constants";
import { attempt, baseline, deadline, enqueue, fixture, selected, transition } from "./delivery/fixtures/journal";
import { spawnEndpointOwner } from "./delivery/fixtures/lifecycle";
import { processIdentity } from "./delivery/process-identity";
import { quiesce, recoverTransition, transitionAssignment } from "./transitions";

const shutdownSchedulingSlackMs = 1000;

test("§11.3 real worker gets SIGTERM then SIGKILL with holder re-verification", async () => {
	const { journal: j, configDir } = fixture();
	const r = selected(j);
	const child = await spawnEndpointOwner(configDir, r, "worker");
	const signals: string[] = [];
	const kill = process.kill;
	const spy = spyOn(process, "kill").mockImplementation((pid, signal) => {
		if (pid === child.pid && signal !== 0) {
			expect(j.endpointLock(r.endpoint_key, deadline())).toMatchObject({
				pid: child.pid,
				process_start: processIdentity(child.pid),
			});
			signals.push(String(signal));
		}
		return kill(pid, signal);
	});
	const started = performance.now();
	try {
		const t = transition(j, r, "runtime", { runtimeId: "replacement" });
		const result = await transitionAssignment(
			j,
			r.context_key,
			j.assignment(r.context_key, deadline()),
			"runtime",
			t.target,
			performance.now() + SESSION_COMMAND_BUDGET_MS,
		);
		expect(result.assignment.runtime_id).toBe("replacement");
		expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
		expect(performance.now() - started).toBeGreaterThanOrEqual(WORKER_STOP_WAIT_MS);
		expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toBe("term\n");
	} finally {
		spy.mockRestore();
		child.kill("SIGKILL");
		await child.exited;
	}
});

test("§11.3 channel observes transitioning and releases the endpoint lock without signals", async () => {
	const { journal: j, raw, configDir } = fixture();
	const r = selected(j);
	const child = await spawnEndpointOwner(configDir, r, "channel");
	raw.query("UPDATE endpoint_lock SET role='channel' WHERE endpoint_key=?").run(r.endpoint_key);
	const kill = process.kill;
	const signals: string[] = [];
	const spy = spyOn(process, "kill").mockImplementation((pid, signal) => {
		if (pid === child.pid && signal !== 0) signals.push(String(signal));
		return kill(pid, signal);
	});
	try {
		const t = transition(j, r, "preference", { preference: "paused" });
		const result = await transitionAssignment(
			j,
			r.context_key,
			j.assignment(r.context_key, deadline()),
			"preference",
			t.target,
			deadline(),
		);
		expect(result.assignment.preference).toBe("paused");
		expect(j.endpointLock(r.endpoint_key, deadline())).toBeNull();
		expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toBe("released\n");
		expect(signals).toEqual([]);
	} finally {
		spy.mockRestore();
		child.kill("SIGKILL");
		await child.exited;
	}
});

test("quiesce refuses a replaced owner token before SIGKILL", async () => {
	const { journal: j, raw, configDir } = fixture();
	const r = selected(j);
	const child = await spawnEndpointOwner(configDir, r, "worker");
	const t = transition(j, r, "runtime", { runtimeId: "replacement" });
	j.enter(r.context_key, t, deadline());
	const kill = process.kill;
	const signals: string[] = [];
	const spy = spyOn(process, "kill").mockImplementation((pid, signal) => {
		if (pid === child.pid && signal !== 0) {
			signals.push(String(signal));
			if (signal === "SIGTERM")
				raw.query("UPDATE endpoint_lock SET owner='replacement' WHERE endpoint_key=?").run(r.endpoint_key);
		}
		return kill(pid, signal);
	});
	try {
		await expect(quiesce(j, r.context_key, t, deadline())).rejects.toMatchObject({ code: "identity_switch_pending" });
		expect(signals).toEqual(["SIGTERM"]);
		expect(j.assignment(r.context_key, deadline())?.state).toBe("transitioning");
	} finally {
		spy.mockRestore();
		child.kill("SIGKILL");
		await child.exited;
	}
});

test("stale recovery finalizes the persisted pending-disable target and refuses a live holder", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", Date.now(), deadline());
	const t = {
		...transition(j, r, "runtime", { runtimeId: "replacement" }),
		startedAt: Date.now() - TRANSITION_STALE_MS - 1,
	};
	j.enter(r.context_key, t, deadline());
	j.pendingDisable(r.context_key, Date.now(), deadline());
	expect(() => recoverTransition(j, r.context_key, deadline())).toThrow(
		expect.objectContaining({ code: "identity_switch_pending" }),
	);
	j.releaseEndpoint(r.endpoint_key, lock.owner, deadline());
	expect(recoverTransition(j, r.context_key, deadline())).toMatchObject({
		runtime_id: "replacement",
		preference: "paused",
		state: "active",
	});
	expect(j.receiver(r.id, deadline()).enabled).toBe(0);
});

test("fresh pending transition cannot recover even without an endpoint holder", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	const t = { ...transition(j, r, "runtime", {}), startedAt: Date.now() };
	j.enter(r.context_key, t, deadline());
	expect(() => recoverTransition(j, r.context_key, deadline())).toThrow(
		expect.objectContaining({ code: "identity_switch_pending" }),
	);
});

test("orchestrated A→B→A retains checkpoints and queues while each kind changes the expected fence", async () => {
	const { journal: j } = fixture();
	const original = selected(j);
	const a = attempt(j, original);
	baseline(j, original, a);
	enqueue(j, original, a);
	j.releaseEndpoint(original.endpoint_key, a.owner, deadline());
	const checkpoint = j.checkpoints(original.id, deadline());
	const inbox = j.inbox(original.id, deadline());
	for (const identityId of ["identity-b", original.identity_id]) {
		const assignment = j.assignment(original.context_key, deadline());
		const r = j.receiver(assignment?.receiver_id ?? "", deadline());
		await transitionAssignment(
			j,
			original.context_key,
			assignment,
			"identity",
			transition(j, r, "identity", { identityId }).target,
			deadline(),
		);
	}
	expect(j.assignment(original.context_key, deadline())?.receiver_id).toBe(original.id);
	expect(j.checkpoints(original.id, deadline())).toEqual(checkpoint);
	expect(j.inbox(original.id, deadline())).toEqual(inbox);
	expect(j.receiver(original.id, deadline()).endpoint_epoch).toBeGreaterThan(original.endpoint_epoch);
});

test("orchestration reports endpoint_busy and source-revision CAS prevents stale callers", async () => {
	const { journal: j } = fixture();
	const first = selected(j);
	const second = selected(j, "codex:two", { endpoint: first.endpoint });
	const assignment = j.assignment(second.context_key, deadline());
	const target = transition(j, second, "preference", { preference: "auto" }).target;
	expect(
		await transitionAssignment(j, second.context_key, assignment, "preference", target, deadline()),
	).toMatchObject({ endpointBusy: true, assignment: { preference: "paused" } });
	const t = transition(j, first, "runtime", { runtimeId: "new" });
	j.enter(first.context_key, t, deadline());
	expect(j.finalize(first.context_key, "wrong", t.sourceRevision, Date.now(), deadline())).toBeNull();
	expect(j.finalize(first.context_key, t.id, "wrong", Date.now(), deadline())).toBeNull();
});

test("a shared endpoint's holder owned by another receiver is neither signalled nor waited for", async () => {
	const { journal: j, raw } = fixture();
	const first = selected(j);
	const second = selected(j, "codex:two", { endpoint: first.endpoint });
	raw.query("INSERT INTO endpoint_lock VALUES (?,?,'worker','other',?,?,1)").run(
		first.endpoint_key,
		first.id,
		process.pid,
		processIdentity(process.pid),
	);
	const kill = spyOn(process, "kill").mockImplementation(() => true);
	try {
		const t = {
			...transition(j, second, "preference", { preference: "paused" }),
			startedAt: Date.now() - TRANSITION_STALE_MS - 1,
		};
		j.enter(second.context_key, t, deadline());
		const start = performance.now();
		await quiesce(j, second.context_key, t, deadline());
		expect(performance.now() - start).toBeLessThan(TICK_IDLE_MS);
		expect(kill).not.toHaveBeenCalled();
		expect(recoverTransition(j, second.context_key, deadline())).toMatchObject({
			state: "active",
			preference: "paused",
		});
		expect(j.endpointLock(first.endpoint_key, deadline())).toMatchObject({ receiver_id: first.id, owner: "other" });
	} finally {
		kill.mockRestore();
	}
});

test("unknown channel holder is never signalled and lock release is still observed", async () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("INSERT INTO endpoint_lock VALUES (?,?,'channel','unknown',0,'unverifiable',1)").run(r.endpoint_key, r.id);
	const t = transition(j, r, "preference", { preference: "paused" });
	j.enter(r.context_key, t, deadline());
	const release = setTimeout(() => j.releaseEndpoint(r.endpoint_key, "unknown", deadline()), 20);
	try {
		await quiesce(j, r.context_key, t, deadline());
		expect(j.endpointLock(r.endpoint_key, deadline())).toBeNull();
	} finally {
		clearTimeout(release);
	}
});

test("a stalled channel remains pending through CHANNEL_STOP_WAIT_MS without receiving a signal", async () => {
	const { journal: j, raw, configDir } = fixture();
	const r = selected(j);
	const child = await spawnEndpointOwner(configDir, r, "worker");
	raw.query("UPDATE endpoint_lock SET role='channel' WHERE endpoint_key=?").run(r.endpoint_key);
	const signals: string[] = [];
	const kill = process.kill;
	const spy = spyOn(process, "kill").mockImplementation((pid, signal) => {
		if (pid === child.pid && signal !== 0) signals.push(String(signal));
		return kill(pid, signal);
	});
	const start = performance.now();
	try {
		const t = transition(j, r, "preference", { preference: "paused" });
		await expect(
			transitionAssignment(
				j,
				r.context_key,
				j.assignment(r.context_key, deadline()),
				"preference",
				t.target,
				deadline(),
			),
		).rejects.toMatchObject({ code: "identity_switch_pending" });
		expect(performance.now() - start).toBeGreaterThanOrEqual(CHANNEL_STOP_WAIT_MS);
		expect(performance.now() - start).toBeLessThan(CHANNEL_STOP_WAIT_MS + shutdownSchedulingSlackMs);
		expect(signals).toEqual([]);
		expect(j.assignment(r.context_key, deadline())).toMatchObject({
			state: "transitioning",
			transition: { target: { preference: "paused" } },
		});
		expect(j.endpointLock(r.endpoint_key, deadline())).toMatchObject({ role: "channel", pid: child.pid });
	} finally {
		spy.mockRestore();
		child.kill("SIGKILL");
		await child.exited;
	}
});

test("chats claim CLI recovers a stale transition after its real worker dies", async () => {
	const { journal: j, configDir } = fixture();
	const r = selected(j);
	const child = await spawnEndpointOwner(configDir, r, "worker");
	try {
		const t = {
			...transition(j, r, "runtime", { runtimeId: "replacement" }),
			startedAt: Date.now() - TRANSITION_STALE_MS - 1,
		};
		j.enter(r.context_key, t, deadline());
		child.kill("SIGKILL");
		await child.exited;
		const command = Bun.spawn(
			[process.execPath, `${import.meta.dir}/../index.ts`, "chats", "claim", "20000000-0000-4000-8000-000000000001"],
			{
				env: {
					...process.env,
					YELLO_CONFIG_DIR: configDir,
					YELLO_SERVER_URL: r.server_url,
					CODEX_THREAD_ID: "one",
					CLAUDE_CODE_SESSION_ID: "",
					YELLO_AGENT_SESSION: "",
					YELLO_SENTRY_DSN: "",
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(command.stdout).text(),
			new Response(command.stderr).text(),
			command.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout)).toMatchObject({ command: "chats.claim", ok: true, data: { changed: true } });
		expect(j.assignment(r.context_key, deadline())).toMatchObject({ state: "active", runtime_id: "replacement" });
		const lock = j.acquireEndpoint(
			r.id,
			j.receiver(r.id, deadline()).assignment_revision,
			"maintenance",
			Date.now(),
			deadline(),
		);
		expect(lock.owner).not.toBe(t.id);
		expect(j.endpointLock(r.endpoint_key, deadline())?.pid).toBe(process.pid);
		j.releaseEndpoint(r.endpoint_key, lock.owner, deadline());
	} finally {
		child.kill("SIGKILL");
		await child.exited;
	}
});
