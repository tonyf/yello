import { expect, test } from "bun:test";
import { join } from "node:path";
import { HOOK_BUDGET_MS, MAX_HOOK_INPUT_BYTES } from "./constants";
import { deliveryContent } from "./envelope";
import { attempt, baseline, deadline, enqueue, selected } from "./fixtures/journal";
import { lifecycleFixture } from "./fixtures/lifecycle";
import { entry } from "./fixtures/runtime";

for (const [name, input, args] of [
	["malformed JSON", "{", ["--harness", "codex"]],
	["oversized stdin", "x".repeat(MAX_HOOK_INPUT_BYTES + 1), ["--harness", "codex"]],
	["missing harness", "{}", []],
	["unknown argument", "{}", ["--harness", "codex", "--unknown"]],
	["invalid harness", "{}", ["--harness", "other"]],
	["invalid event", '{"hook_event_name":"Unknown","session_id":"one"}', ["--harness", "codex"]],
] as const) {
	test(`real hook ${name} emits one empty JSON object and exits zero`, async () => {
		const f = lifecycleFixture();
		const at = performance.now();
		const child = Bun.spawn([process.execPath, entry, "hook", "run", ...args], {
			env: { ...process.env, YELLO_CONFIG_DIR: f.configDir },
			stdin: Buffer.from(input),
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(await child.exited).toBe(0);
		expect(await new Response(child.stdout).text()).toBe("{}\n");
		expect(performance.now() - at).toBeLessThan(HOOK_BUDGET_MS);
	});
}

test("hook budget exhaustion with a held SQLite write lock emits {} within the process-entry deadline", async () => {
	const f = lifecycleFixture();
	selected(f.journal);
	const before = f.journal.statusInputs(deadline());
	const lock = Bun.spawn(
		[
			process.execPath,
			"-e",
			`import { Database } from 'bun:sqlite';
 const db = new Database(${JSON.stringify(join(f.configDir, "delivery/journal.sqlite"))});
 db.run('BEGIN IMMEDIATE'); process.stdout.write('locked\\n'); setInterval(() => db.query('SELECT 1').get(), 1000);`,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const reader = lock.stdout.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toBe("locked\n");
	reader.releaseLock();
	expect(() => f.raw.run("BEGIN IMMEDIATE")).toThrow();
	const at = performance.now();
	const child = Bun.spawn([process.execPath, entry, "hook", "run", "--harness", "codex"], {
		env: { ...process.env, YELLO_CONFIG_DIR: f.configDir },
		stdin: Buffer.from(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "one" })),
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		expect(await child.exited).toBe(0);
		expect(await new Response(child.stdout).text()).toBe("{}\n");
		expect(performance.now() - at).toBeLessThan(HOOK_BUDGET_MS);
	} finally {
		child.kill();
		lock.kill();
		await Promise.all([child.exited, lock.exited]);
	}
	expect(f.journal.statusInputs(deadline())).toEqual(before);
});

test("hook budget includes blocked stdin", async () => {
	const f = lifecycleFixture();
	const at = performance.now();
	const child = Bun.spawn([process.execPath, entry, "hook", "run", "--harness", "codex"], {
		env: { ...process.env, YELLO_CONFIG_DIR: f.configDir },
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});
	try {
		expect(await child.exited).toBe(0);
		expect(await new Response(child.stdout).text()).toBe("{}\n");
		expect(performance.now() - at).toBeLessThan(HOOK_BUDGET_MS);
	} finally {
		child.kill();
		await child.exited;
	}
});

for (const harness of ["codex", "claude"] as const) {
	for (const event of ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop"] as const) {
		const subagent = event === "SubagentStart" || event === "SubagentStop";
		const sessionId = harness === "codex" && subagent ? "child" : "one";
		test(`real CLI ${harness} ${event} emits the complete hook wire object`, async () => {
			const context = `${harness}:${sessionId}`;
			const f = lifecycleFixture(context);
			const r = selected(f.journal, context, {
				endpoint: harness === "codex" ? { harness, threadId: sessionId, socketPath: null } : { harness, sessionId },
			});
			const a = attempt(f.journal, r);
			baseline(f.journal, r, a);
			enqueue(f.journal, r, a);
			const head = f.journal.head(r.id, deadline());
			if (!head) throw new Error("No head");
			const child = Bun.spawn([process.execPath, entry, "hook", "run", "--harness", harness], {
				env: { ...process.env, YELLO_CONFIG_DIR: f.configDir, CLAUDE_PID: String(process.pid) },
				stdin: Buffer.from(
					JSON.stringify({
						hook_event_name: event,
						session_id: "one",
						...(subagent ? { agent_id: "child" } : {}),
					}),
				),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(await child.exited).toBe(0);
			let expected: unknown;
			if (event === "SessionStart" || event === "SubagentStart") {
				const description =
					harness === "claude" && event === "SubagentStart"
						? `Yello context \`${context}\` is shared with the main session; yello commands act as its identity and only the main session receives messages.`
						: `Yello context \`${context}\` has identity \`owner/agent\`, receive preference \`auto\`. Run \`yello agent status\` for delivery state.`;
				expected = { hookSpecificOutput: { hookEventName: event, additionalContext: description } };
			} else if (harness === "claude" && event === "SubagentStop") expected = {};
			else {
				const content = deliveryContent(head, r, event);
				expected =
					event === "UserPromptSubmit"
						? { hookSpecificOutput: { hookEventName: event, additionalContext: content } }
						: { decision: "block", reason: content };
			}
			expect(await new Response(child.stdout).text()).toBe(`${JSON.stringify(expected)}\n`);
		});
	}
}

test("hook death after reserve and before stdout retains the offered row and unacknowledged Stop chain", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	const args = [entry, "hook", "run", "--harness", "codex"];
	const options = {
		env: { ...process.env, YELLO_CONFIG_DIR: f.configDir },
		stdin: Buffer.from(JSON.stringify({ hook_event_name: "Stop", session_id: "one" })),
		stdout: "pipe",
		stderr: "pipe",
	} as const;
	const crashed = Bun.spawn(
		[process.execPath, "--preload", join(import.meta.dir, "fixtures/hook-reserve-crash.ts"), ...args],
		options,
	);
	await crashed.exited;
	expect(crashed.signalCode).toBe("SIGKILL");
	expect(await new Response(crashed.stdout).text()).toBe("");
	const head = f.journal.head(r.id, deadline());
	expect(head).toMatchObject({ phase: "offered", offers: 1 });
	expect(f.journal.receipts(r.id, deadline())).toEqual([]);
	const chain = f.journal.continuation(r.context_key, deadline());
	expect(chain).toMatchObject({ blocks: 1, last_batch_id: head?.id });
	const retry = Bun.spawn([process.execPath, ...args], {
		...options,
		stdin: Buffer.from(JSON.stringify({ hook_event_name: "Stop", session_id: "one", stop_hook_active: true })),
	});
	expect(await retry.exited).toBe(0);
	expect(await new Response(retry.stdout).text()).toBe("{}\n");
	expect(f.journal.head(r.id, deadline())).toEqual(head);
	expect(f.journal.continuation(r.context_key, deadline())).toEqual(chain);
});
