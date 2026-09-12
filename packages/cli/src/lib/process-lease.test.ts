import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acquireLoginLease } from "./agent-storage";
import { CliError } from "./json-output";
import { acquireProcessLease } from "./process-lease";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length) await cleanups.pop()?.();
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "yello-process-lease-"));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));

	return root;
}

const busy = () => new CliError("busy", "busy");

test("a live owner cannot expire by age and an old release cannot remove a replacement", () => {
	const path = join(fixture(), "lock");
	const release = acquireProcessLease(path, busy());
	utimesSync(path, new Date(0), new Date(0));
	expect(() => acquireProcessLease(path, busy())).toThrow("busy");
	release();
	const replacement = acquireProcessLease(path, busy());
	const owner = readdirSync(path);
	release();
	expect(readdirSync(path)).toEqual(owner);
	replacement();
});

test("old empty installer lock files are reclaimed without removing live directory locks", () => {
	const path = join(fixture(), "lock");
	writeFileSync(path, "");
	utimesSync(path, new Date(0), new Date(0));
	const release = acquireProcessLease(path, busy());
	expect(readdirSync(path)).toHaveLength(1);
	release();
});

test("SIGKILL leaves recoverable startup, provisioning, and legacy installer leases", async () => {
	const root = fixture();
	const home = join(root, "claude");
	mkdirSync(home);

	const previous = {
		YELLO_CONFIG_DIR: process.env.YELLO_CONFIG_DIR,
		CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
	};

	process.env.YELLO_CONFIG_DIR = root;
	process.env.CLAUDE_CONFIG_DIR = home;
	cleanups.push(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	const leaseModule = resolve(import.meta.dir, "process-lease.ts");
	const storageModule = resolve(import.meta.dir, "agent-storage.ts");
	const errorModule = resolve(import.meta.dir, "json-output.ts");

	const child = Bun.spawn(
		[
			process.execPath,
			"--no-env-file",
			"--eval",
			`
import { acquireProcessLease } from ${JSON.stringify(leaseModule)};
import { acquireLoginLease } from ${JSON.stringify(storageModule)};
import { CliError } from ${JSON.stringify(errorModule)};
acquireLoginLease("startup:codex:one", "native-startup");
acquireLoginLease("explicit:attempt", "https://test.example");
for (const path of ${JSON.stringify([join(home, ".yello-hooks-install.lock"), join(home, "settings.json.yello.lock")])}) acquireProcessLease(path, new CliError("busy", "busy"));
console.log("ready"); setInterval(() => {}, 1000);
`,
		],
		{ env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
	);

	cleanups.push(async () => {
		child.kill();
		await child.exited;
	});
	const reader = child.stdout.getReader();
	const first = await reader.read();
	expect(new TextDecoder().decode(first.value)).toContain("ready");
	reader.releaseLock();
	expect(() => acquireLoginLease("startup:codex:one", "native-startup")).toThrow("already in progress");
	child.kill("SIGKILL");
	await child.exited;
	const startup = acquireLoginLease("startup:codex:one", "native-startup");
	const provisioning = acquireLoginLease("explicit:attempt", "https://test.example");
	startup();
	provisioning();

	for (const path of [join(home, ".yello-hooks-install.lock"), join(home, "settings.json.yello.lock")]) {
		const release = acquireProcessLease(path, busy());
		expect(readdirSync(path)).toHaveLength(1);
		release();
	}
});
