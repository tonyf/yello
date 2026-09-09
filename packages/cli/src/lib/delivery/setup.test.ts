import { expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deadline, selected } from "./fixtures/journal";
import { authorize, lifecycleFixture } from "./fixtures/lifecycle";
import { until } from "./fixtures/runtime";
import { claudeConfiguration, cliInvocation, shellQuote, startCodexWorker } from "./setup";
import { hooksStatus } from "./status";

test("Claude config writer pins only the config directory, uses session path and mode 0600", () => {
	const f = lifecycleFixture("claude:one");
	const r = selected(f.journal, f.context, { endpoint: { harness: "claude", sessionId: "one" } });
	const result = claudeConfiguration(r);
	if (!result) throw new Error("Expected Claude config");
	expect(result.configPath).toBe(join(f.configDir, "delivery", "claude", "one.json"));
	expect(statSync(result.configPath).mode & 0o777).toBe(0o600);
	const [command, ...args] = cliInvocation();
	expect(JSON.parse(readFileSync(result.configPath, "utf8"))).toEqual({
		mcpServers: {
			yello: { type: "stdio", command, args: [...args, "hook", "channel"], env: { YELLO_CONFIG_DIR: f.configDir } },
		},
	});
	expect(result.resumeCommand).toContain("'--dangerously-load-development-channels' 'server:yello'");
});

test("Codex worker spawn checks current eligibility conditions and refuses a live worker", async () => {
	const f = lifecycleFixture();
	const path = join(f.configDir, "control.sock");
	writeFileSync(path, "");
	const r = selected(f.journal, f.context, { endpoint: { harness: "codex", threadId: "one", socketPath: path } });
	const lock = f.journal.acquireEndpoint(r.id, r.assignment_revision, "worker", Date.now(), deadline());
	expect(
		await startCodexWorker(
			f.journal,
			f.journal.receiver(r.id, deadline()),
			f.journal.assignment(r.context_key, deadline()),
			deadline(),
		),
	).toBeNull();
	f.journal.releaseEndpoint(r.endpoint_key, lock.owner, deadline());
	for (const update of [
		"UPDATE assignment SET preference='paused'",
		"UPDATE receiver SET enabled=0",
		"UPDATE receiver SET push_unsupported=1",
	]) {
		f.raw.query(update).run();
		expect(
			await startCodexWorker(
				f.journal,
				f.journal.receiver(r.id, deadline()),
				f.journal.assignment(r.context_key, deadline()),
				deadline(),
			),
		).toBeNull();
		f.raw.query("UPDATE assignment SET preference='auto'").run();
		f.raw.query("UPDATE receiver SET enabled=1,push_unsupported=0").run();
	}
	expect(existsSync(join(f.configDir, "delivery", `${r.id}.log`))).toBe(false);
});

test("a network-blocking Codex sandbox skips worker launch before reading the journal", async () => {
	const f = lifecycleFixture();
	const path = join(f.configDir, "control.sock");
	writeFileSync(path, "");
	const r = selected(f.journal, f.context, { endpoint: { harness: "codex", threadId: "one", socketPath: path } });
	const assignment = f.journal.assignment(r.context_key, deadline());
	const previous = process.env.CODEX_SANDBOX_NETWORK_DISABLED;
	const lock = spyOn(f.journal, "endpointLock");
	const spawn = spyOn(childProcess, "spawn").mockImplementation(() => {
		throw new Error("Unexpected spawn");
	});
	process.env.CODEX_SANDBOX_NETWORK_DISABLED = "1";
	try {
		expect(await startCodexWorker(f.journal, r, assignment, deadline())).toBeNull();
		expect(lock).not.toHaveBeenCalled();
		expect(spawn).not.toHaveBeenCalled();
		expect(existsSync(join(f.configDir, "delivery", `${r.id}.log`))).toBe(false);
	} finally {
		lock.mockRestore();
		spawn.mockRestore();
		if (previous === undefined) delete process.env.CODEX_SANDBOX_NETWORK_DISABLED;
		else process.env.CODEX_SANDBOX_NETWORK_DISABLED = previous;
	}
});

test("eligible worker spawns the registered run command detached and truncates its log", async () => {
	const f = lifecycleFixture();
	await authorize(f.storage);
	const path = join(f.configDir, "control.sock");
	writeFileSync(path, "");
	const r = selected(f.journal, f.context, { endpoint: { harness: "codex", threadId: "one", socketPath: path } });
	const logPath = join(f.configDir, "delivery", `${r.id}.log`);
	writeFileSync(logPath, "old-log");
	const argv = process.argv[1];
	process.argv[1] = join(import.meta.dir, "../../index.ts");
	try {
		const result = await startCodexWorker(
			f.journal,
			f.journal.receiver(r.id, deadline()),
			f.journal.assignment(r.context_key, deadline()),
			deadline(),
		);
		expect(result).toMatchObject({ pid: expect.any(Number), logPath });
		const workerLogWaitMs = 3000;
		const workerLogPollMs = 10;
		const stopAt = performance.now() + workerLogWaitMs;
		// The worker disables the receiver before it releases the lock on exit.
		while (
			(f.journal.receiver(r.id, deadline()).enabled || f.journal.endpointLock(r.endpoint_key, deadline())) &&
			performance.now() < stopAt
		)
			await Bun.sleep(workerLogPollMs);
		expect(readFileSync(logPath, "utf8")).not.toContain("old-log");
		expect(f.journal.receiver(r.id, deadline())).toMatchObject({
			enabled: 0,
			failure: { code: "delivery_unauthorized" },
		});
		expect(f.journal.endpointLock(r.endpoint_key, deadline())).toBeNull();
		expect(statSync(logPath).mode & 0o777).toBe(0o600);
	} finally {
		if (argv !== undefined) process.argv[1] = argv;
	}
});

test("read-only hook evidence requires every exact current-CLI handler and honors registered config path", () => {
	const f = lifecycleFixture();
	const configPath = join(f.configDir, "custom-hooks.json");
	writeFileSync(join(f.configDir, "delivery", "hooks.json"), JSON.stringify({ codex: { configPath } }));
	const command = `YELLO_CONFIG_DIR=${shellQuote(resolve(f.configDir))} exec ${[...cliInvocation(), "hook", "run", "--harness", "codex"].map(shellQuote).join(" ")} # yello-native:codex`;
	const hooks = Object.fromEntries(
		["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "Stop"].map((event) => [
			event,
			[{ hooks: [{ type: "command", command }] }],
		]),
	);
	writeFileSync(configPath, JSON.stringify({ hooks }));
	expect(hooksStatus("codex")).toEqual({ installed: true, configPath });
	delete hooks.SubagentStop;
	writeFileSync(configPath, JSON.stringify({ hooks }));
	expect(hooksStatus("codex").installed).toBe(false);
	hooks.SubagentStop = [
		{ hooks: [{ type: "command", command: "exec other hook run --harness codex # yello-native:codex" }] },
	];
	writeFileSync(configPath, JSON.stringify({ hooks }));
	expect(hooksStatus("codex").installed).toBe(false);
	mkdirSync(join(f.configDir, "codex"));
});

test("the inherited worker log descriptor appends after external truncation without a sparse prefix", async () => {
	const f = lifecycleFixture();
	const socketPath = join(f.configDir, "socket");
	writeFileSync(socketPath, "");
	const r = selected(f.journal, f.context, { endpoint: { harness: "codex", threadId: "one", socketPath } });
	const argv = process.argv[1];
	process.argv[1] = join(import.meta.dir, "fixtures/log-writer.ts");
	let pid: number | undefined;
	try {
		const result = await startCodexWorker(f.journal, r, f.journal.assignment(r.context_key, deadline()), deadline());
		if (!result) throw new Error("No worker");
		pid = result.pid;
		await until(() => existsSync(join(f.configDir, "log-ready")));
		expect(readFileSync(result.logPath, "utf8")).toBe("before");
		truncateSync(result.logPath);
		writeFileSync(join(f.configDir, "log-release"), "release");
		await until(() => existsSync(join(f.configDir, "log-done")));
		expect(readFileSync(result.logPath, "utf8")).toBe("after");
		expect(statSync(result.logPath).size).toBe(5);
	} finally {
		if (argv !== undefined) process.argv[1] = argv;
		if (pid) {
			try {
				process.kill(pid, "SIGTERM");
			} catch {}
		}
	}
});
