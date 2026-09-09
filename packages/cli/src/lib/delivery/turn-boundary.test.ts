import { expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DeliveryClient } from "./client";
import { CATCH_UP_PROMPT_MAX_MS, MAX_CONTINUATIONS, OUTPUT_RESERVE_MS } from "./constants";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import { attempt, baseline, deadline, enqueue, selected, selector, transition } from "./fixtures/journal";
import { lifecycleFixture } from "./fixtures/lifecycle";
import { until } from "./fixtures/runtime";
import { processIdentity } from "./process-identity";
import { turnBoundary } from "./turn-boundary";

for (const harness of ["codex", "claude"] as const) {
	for (const event of ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop"] as const) {
		test(`${harness} ${event} emits the complete §12.5 JSON shape`, async () => {
			const childEvent = event === "SubagentStart" || event === "SubagentStop";
			const sessionId = harness === "codex" && childEvent ? "child" : "one";
			const context = `${harness}:${sessionId}`;
			const f = lifecycleFixture(context);
			const receiver = selected(
				f.journal,
				context,
				harness === "claude" ? { endpoint: { harness: "claude", sessionId } } : {},
			);
			const a = attempt(f.journal, receiver);
			baseline(f.journal, receiver, a);
			enqueue(f.journal, receiver, a);
			const head = f.journal.head(receiver.id, deadline());
			if (!head) throw new Error("Missing head");
			process.env.CLAUDE_PID = String(process.pid);
			const input = { hook_event_name: event, session_id: "one", ...(childEvent ? { agent_id: "child" } : {}) };
			const output = await turnBoundary(f.journal, harness, input, deadline());
			if (event === "SessionStart")
				expect(output).toEqual({
					hookSpecificOutput: {
						hookEventName: event,
						additionalContext: `Yello context \`${context}\` has identity \`owner/agent\`, receive preference \`auto\`. Run \`yello agent status\` for delivery state.`,
					},
				});
			else if (event === "SubagentStart")
				expect(output).toEqual({
					hookSpecificOutput: {
						hookEventName: event,
						additionalContext:
							harness === "claude"
								? `Yello context \`${context}\` shares the main session’s identity. Commands use that identity. Only the main session receives messages.`
								: `Yello context \`${context}\` has identity \`owner/agent\`, receive preference \`auto\`. Run \`yello agent status\` for delivery state.`,
					},
				});
			else if (harness === "claude" && event === "SubagentStop") expect(output).toEqual({});
			else {
				const content = deliveryContent(head, receiver, event);
				expect(output).toEqual(
					event === "UserPromptSubmit"
						? { hookSpecificOutput: { hookEventName: event, additionalContext: content } }
						: { decision: "block", reason: content },
				);
			}
		});
	}
	for (const event of ["UserPromptSubmit", "Stop"] as const) {
		test(`${harness} ${event} agent_id handling`, async () => {
			const f = lifecycleFixture(`${harness}:one`);
			const r = selected(
				f.journal,
				f.context,
				harness === "claude" ? { endpoint: { harness: "claude", sessionId: "one" } } : {},
			);
			const a = attempt(f.journal, r);
			baseline(f.journal, r, a);
			enqueue(f.journal, r, a);
			const result = await turnBoundary(
				f.journal,
				harness,
				{ hook_event_name: event, session_id: "one", agent_id: "child" },
				deadline(),
			);
			if (harness === "claude") {
				expect(result).toEqual({});
				expect(f.journal.head(r.id, deadline())?.phase).toBe("queued");
			} else expect(result).not.toEqual({});
		});
	}
}

test("unassigned SessionStart and Codex SubagentStart use their exact descriptions without journal mutations", async () => {
	const f = lifecycleFixture();
	expect(
		await turnBoundary(f.journal, "codex", { hook_event_name: "SessionStart", session_id: "one" }, deadline()),
	).toEqual({
		hookSpecificOutput: {
			hookEventName: "SessionStart",
			additionalContext:
				"Yello context `codex:one` is unassigned. Select existing authorized credentials with `yello agent use <owner/agent>`.",
		},
	});
	expect(
		await turnBoundary(
			f.journal,
			"codex",
			{ hook_event_name: "SubagentStart", session_id: "one", agent_id: "child" },
			deadline(),
		),
	).toEqual({
		hookSpecificOutput: {
			hookEventName: "SubagentStart",
			additionalContext:
				"This Codex subagent context is unassigned. Select an identity with `yello agent use <owner/agent>`. Claim a chat with `yello chats claim <chat>`. Messages arrive when this subagent stops.",
		},
	});
	expect(f.journal.statusInputs(deadline())).toEqual([]);
});

test("Claude SessionStart registers the harness instance and missing PID leaves hooks eligible", async () => {
	const f = lifecycleFixture("claude:one");
	const r = selected(f.journal, f.context, { endpoint: { harness: "claude", sessionId: "one" } });
	await turnBoundary(f.journal, "claude", { hook_event_name: "SessionStart", session_id: "one" }, deadline());
	expect(f.journal.receiver(r.id, deadline())).toMatchObject({
		enabled: 1,
		failure: { code: "harness_pid_unavailable", subsystem: "hook" },
	});
	process.env.CLAUDE_PID = String(process.pid);
	const start = processIdentity(process.pid);
	if (!start) throw new Error("No start");
	await turnBoundary(f.journal, "claude", { hook_event_name: "SessionStart", session_id: "one" }, deadline());
	expect(f.journal.binding(process.pid, start, deadline())?.context_key).toBe(f.context);
});

test("Stop continuation requires ack, survives a transition, and stops at MAX_CONTINUATIONS", async () => {
	const f = lifecycleFixture();
	let r = selected(f.journal);
	let a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	for (let i = 0; i <= MAX_CONTINUATIONS; i++) enqueue(f.journal, r, a, i);
	for (let i = 0; i < MAX_CONTINUATIONS; i++) {
		const output = await turnBoundary(
			f.journal,
			"codex",
			{ hook_event_name: "Stop", session_id: "one", stop_hook_active: i > 0 },
			deadline(),
		);
		expect(output).toMatchObject({ decision: "block" });
		expect(
			await turnBoundary(
				f.journal,
				"codex",
				{ hook_event_name: "Stop", session_id: "one", stop_hook_active: true },
				deadline(),
			),
		).toEqual({});
		const head = f.journal.head(r.id, deadline());
		if (!head) throw new Error("Missing head");
		f.journal.ack(selector(r, head.id), Date.now(), deadline());
		if (i === 0) {
			f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
			const next = transition(f.journal, r, "preference", { preference: "auto" });
			f.journal.enter(r.context_key, next, deadline());
			f.journal.finalize(r.context_key, next.id, r.assignment_revision, Date.now(), deadline());
			r = f.journal.receiver(r.id, deadline());
			a = attempt(f.journal, r);
		}
	}
	expect(f.journal.continuation(r.context_key, deadline())?.blocks).toBe(MAX_CONTINUATIONS);
	expect(
		await turnBoundary(
			f.journal,
			"codex",
			{ hook_event_name: "Stop", session_id: "one", stop_hook_active: true },
			deadline(),
		),
	).toEqual({});
	expect(f.journal.head(r.id, deadline())?.phase).toBe("queued");
	expect(
		await turnBoundary(
			f.journal,
			"codex",
			{ hook_event_name: "Stop", session_id: "one", stop_hook_active: false },
			deadline(),
		),
	).toMatchObject({ decision: "block" });
	expect(f.journal.continuation(r.context_key, deadline())?.blocks).toBe(1);
});

test("catch-up never skips a fresh scan and releases the hook lock after prompt quiet", async () => {
	const { DeliveryClient } = await import("./client");
	const { controlledStream, fakeFetch, wire } = await import("./fixtures/stream-scenarios");
	const { chatId, generation } = await import("./fixtures/journal");
	const { catchUp } = await import("./turn-boundary");
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	let requests = 0;
	const client = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(() => {
			requests++;
			return controlledStream(
				wire([
					{ type: "hello", identityId: r.identity_id, runtimeId: r.runtime_id },
					{ type: "source", source: { chatId, generation, position: "0" } },
					{ type: "initialized" },
				]),
			).response;
		}),
	);
	try {
		await catchUp(f.journal, r.id, r.assignment_revision, false, deadline(), client);
		const first = requests;
		await catchUp(f.journal, r.id, r.assignment_revision, false, deadline(), client);
		expect(first).toBe(2);
		expect(requests).toBe(4);
		expect(f.journal.endpointLock(r.endpoint_key, deadline())).toBeNull();
		expect(f.journal.connection(r.id, deadline())).toBeNull();
	} finally {
		client.close();
	}
});

test("Claude SessionStart binding renewal resets stopped push with exactly one epoch increment", async () => {
	const f = lifecycleFixture("claude:one");
	const r = selected(f.journal, f.context, { endpoint: { harness: "claude", sessionId: "one" } });
	process.env.CLAUDE_PID = String(process.pid);
	const start = processIdentity(process.pid);
	if (!start) throw new Error("No identity");
	f.journal.registerBinding(
		{ pid: process.pid, processStart: start, hookStart: "1", contextKey: f.context },
		Date.now(),
		deadline(),
	);
	f.journal.failure(
		r.id,
		{ assignmentRevision: r.assignment_revision, endpointEpoch: r.endpoint_epoch, routeRevision: r.route_revision },
		{ code: "internal_error", message: "Push stopped", subsystem: "push", endpointEpoch: r.endpoint_epoch, at: 1 },
		true,
		deadline(),
	);
	await turnBoundary(f.journal, "claude", { hook_event_name: "SessionStart", session_id: "one" }, deadline());
	expect(f.journal.receiver(r.id, deadline()).endpoint_epoch).toBe(r.endpoint_epoch + 1);
});

test("a new Stop chain clears continuation even while the receiver is paused", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	await turnBoundary(f.journal, "codex", { hook_event_name: "Stop", session_id: "one" }, deadline());
	const head = f.journal.head(r.id, deadline());
	if (!head) throw new Error("No head");
	f.journal.ack(selector(r, head.id), Date.now(), deadline());
	f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	const next = transition(f.journal, r, "preference", { preference: "paused" });
	f.journal.enter(r.context_key, next, deadline());
	f.journal.finalize(r.context_key, next.id, next.sourceRevision, Date.now(), deadline());
	expect(f.journal.continuation(r.context_key, deadline())?.blocks).toBe(1);
	const before = f.journal.receiver(r.id, deadline());
	expect(
		await turnBoundary(
			f.journal,
			"codex",
			{ hook_event_name: "Stop", session_id: "one", stop_hook_active: false },
			deadline(),
		),
	).toEqual({});
	expect(f.journal.continuation(r.context_key, deadline())).toBeNull();
	expect(f.journal.receiver(r.id, deadline())).toEqual(before);
});

test("prompt catch-up bounds SQLite waits after acquiring the hook lock", async () => {
	const { DeliveryClient } = await import("./client");
	const { controlledStream, fakeFetch, wire } = await import("./fixtures/stream-scenarios");
	const { catchUp } = await import("./turn-boundary");
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const client = new DeliveryClient(
		r,
		async () => "token",
		fakeFetch(
			() => controlledStream(wire([{ type: "hello", identityId: r.identity_id, runtimeId: r.runtime_id }])).response,
		),
	);
	const record = f.journal.record.bind(f.journal);
	const spy = spyOn(f.journal, "record").mockImplementationOnce((...args) => {
		f.raw.run("BEGIN IMMEDIATE");
		try {
			return record(...args);
		} finally {
			f.raw.run("ROLLBACK");
		}
	});
	const at = performance.now();
	try {
		await catchUp(f.journal, r.id, r.assignment_revision, false, deadline(), client);
		expect(performance.now() - at).toBeLessThan(CATCH_UP_PROMPT_MAX_MS);
		expect(spy).toHaveBeenCalled();
		expect(f.journal.endpointLock(r.endpoint_key, deadline())).toBeNull();
		expect(f.journal.receiver(r.id, deadline()).failure?.code).toBe("journal_busy");
	} finally {
		spy.mockRestore();
		client.close();
	}
});

for (const changed of [false, true]) {
	test(`hook diagnostics use the captured fences with lifecycle changed ${changed}`, async () => {
		const { DeliveryFailure } = await import("./errors");
		const f = lifecycleFixture();
		const r = selected(f.journal);
		const a = attempt(f.journal, r);
		baseline(f.journal, r, a);
		enqueue(f.journal, r, a);
		let before = f.journal.receiver(r.id, deadline());
		const reservation = spyOn(f.journal, "reserve").mockImplementation(() => {
			if (changed) {
				f.journal.enter(
					r.context_key,
					transition(f.journal, r, "preference", { preference: "paused" }),
					deadline(),
				);
				before = f.journal.receiver(r.id, deadline());
			}
			throw new DeliveryFailure("Cannot render", "content_too_large", "stop");
		});
		try {
			await expect(
				turnBoundary(f.journal, "codex", { hook_event_name: "UserPromptSubmit", session_id: "one" }, deadline()),
			).rejects.toMatchObject({ code: "content_too_large" });
			if (changed) expect(f.journal.receiver(r.id, deadline())).toEqual(before);
			else
				expect(f.journal.receiver(r.id, deadline()).failure).toMatchObject({
					code: "content_too_large",
					subsystem: "hook",
					endpointEpoch: r.endpoint_epoch,
				});
			expect(f.journal.head(r.id, deadline())?.phase).toBe("queued");
		} finally {
			reservation.mockRestore();
		}
	});
}

test("hook diagnostic SQLite waits keep the original remaining deadline", async () => {
	const { DeliveryFailure } = await import("./errors");
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	const before = f.journal.receiver(r.id, deadline());
	const reservation = spyOn(f.journal, "reserve").mockImplementation(() => {
		f.raw.run("BEGIN IMMEDIATE");
		throw new DeliveryFailure("Cannot render", "content_too_large", "stop");
	});
	const at = performance.now();
	try {
		await expect(
			turnBoundary(f.journal, "codex", { hook_event_name: "UserPromptSubmit", session_id: "one" }, at + 1500),
		).rejects.toMatchObject({ code: "content_too_large" });
		expect(performance.now() - at).toBeLessThan(1500);
	} finally {
		reservation.mockRestore();
		f.raw.run("ROLLBACK");
	}
	expect(f.journal.receiver(r.id, deadline())).toEqual(before);
});

test("SQLite contention during initial catch-up lock acquisition uses the prompt deadline", async () => {
	const { catchUp } = await import("./turn-boundary");
	const f = lifecycleFixture();
	const r = selected(f.journal);
	f.raw.run("BEGIN IMMEDIATE");
	const at = performance.now();
	try {
		await expect(catchUp(f.journal, r.id, r.assignment_revision, false, deadline())).rejects.toMatchObject({
			code: "journal_busy",
		});
		expect(performance.now() - at).toBeLessThan(CATCH_UP_PROMPT_MAX_MS);
	} finally {
		f.raw.run("ROLLBACK");
	}
	expect(f.journal.endpointLock(r.endpoint_key, deadline())).toBeNull();
});

for (const [event, agentId, launch] of [
	["UserPromptSubmit", undefined, "spawn"],
	["Stop", undefined, "spawn"],
	["SubagentStop", "child", "skip"],
	["UserPromptSubmit", "child", "skip"],
	["Stop", "child", "skip"],
	["Stop", undefined, "live"],
	["UserPromptSubmit", undefined, "fail"],
	["Stop", undefined, "fail"],
] as const) {
	test(`Codex ${event} worker launch ${launch} with agent_id ${agentId} preserves reserved output`, async () => {
		const context = event === "SubagentStop" ? "codex:child" : "codex:one";
		const f = lifecycleFixture(context);
		const socketPath = join(f.configDir, "control.sock");
		writeFileSync(socketPath, "");
		const r = selected(f.journal, context, {
			endpoint: { harness: "codex", threadId: context.slice("codex:".length), socketPath },
		});
		const a = attempt(f.journal, r);
		baseline(f.journal, r, a);
		enqueue(f.journal, r, a);
		const head = f.journal.head(r.id, deadline());
		if (!head) throw new Error("Missing head");
		if (launch !== "live") f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		const child = new childProcess.ChildProcess();
		const spawn = spyOn(childProcess, "spawn").mockReturnValue(child);
		const client = new DeliveryClient(r, async () => {
			throw new DeliveryFailure("Offline", "delivery_unavailable", "retry");
		});
		const previous = process.env.CODEX_SANDBOX_NETWORK_DISABLED;
		delete process.env.CODEX_SANDBOX_NETWORK_DISABLED;
		const at = performance.now();
		const hookDeadline = at + OUTPUT_RESERVE_MS * 3;
		try {
			const pending = turnBoundary(
				f.journal,
				"codex",
				{ hook_event_name: event, session_id: "one", ...(agentId ? { agent_id: agentId } : {}) },
				hookDeadline,
				client,
			);
			if (launch !== "skip" && launch !== "live") {
				await until(() => spawn.mock.calls.length === 1);
				expect(f.journal.endpointLock(r.endpoint_key, deadline())).toBeNull();
				expect(f.journal.head(r.id, deadline())?.phase).toBe("offered");
			}
			if (launch === "fail") child.emit("error", new Error("Launch failed"));
			if (launch === "spawn") child.emit("spawn");
			const output = await pending;
			const content = deliveryContent(head, r, event);
			expect(output).toEqual(
				event === "UserPromptSubmit"
					? { hookSpecificOutput: { hookEventName: event, additionalContext: content } }
					: { decision: "block", reason: content },
			);
			expect(spawn).toHaveBeenCalledTimes(launch === "skip" || launch === "live" ? 0 : 1);
			expect(performance.now()).toBeLessThan(hookDeadline);
		} finally {
			spawn.mockRestore();
			client.close();
			if (previous === undefined) delete process.env.CODEX_SANDBOX_NETWORK_DISABLED;
			else process.env.CODEX_SANDBOX_NETWORK_DISABLED = previous;
		}
	});
}
