#!/usr/bin/env bun

/**
 * Dev-stack orchestrator: one single-app `portless run` per workspace package.
 *
 * Portless's multi-app runner (`portless --script <name>` from the repo root)
 * registers the fixed hostnames from portless.json and never applies the
 * git-worktree branch prefix, so concurrent worktrees fight over the same
 * routes. The single-app path DOES apply the prefix, but it doesn't read the
 * root portless.json from a package cwd — so this script reads the apps map
 * itself and passes each app's base name via `--name` (worktree prefix still
 * applies on top).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const PORTLESS_BIN = existsSync(join(ROOT, "node_modules/.bin/portless"))
	? join(ROOT, "node_modules/.bin/portless")
	: "portless";
const PROXY_STATE_TIMEOUT_MS = 10_000;
const PROXY_STATE_POLL_MS = 250;

type App = { dir: string; name: string; label: string };

const scriptName = Bun.argv[2];

const children = new Map<App, Bun.Subprocess>();
let shuttingDown = false;

async function main() {
	if (!scriptName || scriptName.startsWith("-")) {
		throw new Error("Usage: bun run scripts/dev-stack.ts <script-name>   (e.g. dev:web, dev:backend)");
	}

	const apps = await getAppsForScript(scriptName);
	if (apps.length === 0) {
		throw new Error(`No portless.json app defines a "${scriptName}" script.`);
	}

	// Start one child first and wait for its route to register before spawning
	// the rest: concurrent children could race to auto-start the proxy, and the
	// server resolves DATABASE_URL/REDIS_URL against the route table at boot —
	// infra routes must exist by then (INFRA_FIRST puts postgres up front).
	// If the route never shows up, spawn anyway and let portless report.
	const [first, ...rest] = apps;
	spawnApp(first, scriptName);
	await waitForFirstRoute(first);
	for (const app of rest) {
		if (shuttingDown) break;
		spawnApp(app, scriptName);
	}

	const [firstExit] = await Promise.race([...children.values()].map((child) => child.exited.then((code) => [code])));
	// In dev, every service is long-lived: any child exiting means the stack
	// is going down. Mirror the failed child's exit code.
	await shutdown();
	process.exit(firstExit ?? 1);
}

/** Infra labels started before app servers (see the route-registration note in main). */
const INFRA_FIRST = ["postgres", "redis"];

/** Apps from the root portless.json whose package defines the requested script. */
async function getAppsForScript(script: string): Promise<App[]> {
	const config = await Bun.file(join(ROOT, "portless.json")).json();
	const apps: App[] = [];
	for (const [dir, entry] of Object.entries(config.apps ?? {})) {
		const name = (entry as { name?: string }).name;
		if (!name) continue;
		const pkg = Bun.file(join(ROOT, dir, "package.json"));
		if (!(await pkg.exists())) continue;
		const scripts = ((await pkg.json()) as { scripts?: Record<string, string> }).scripts ?? {};
		if (!scripts[script]) continue;
		apps.push({ dir, name, label: name.split(".")[0] ?? dir });
	}
	const priority = (app: App) => {
		const index = INFRA_FIRST.indexOf(app.label);
		return index === -1 ? INFRA_FIRST.length : index;
	};
	return apps.sort((a, b) => priority(a) - priority(b));
}

function spawnApp(app: App, script: string) {
	const child = Bun.spawn([PORTLESS_BIN, "run", "--name", app.name, "--script", script], {
		cwd: join(ROOT, app.dir),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	children.set(app, child);
	void forwardOutput(app.label, child.stdout, process.stdout);
	void forwardOutput(app.label, child.stderr, process.stderr);
	return child;
}

/** Prefix each output line with the app label, e.g. `[api] ...`. */
async function forwardOutput(label: string, stream: unknown, sink: NodeJS.WriteStream) {
	if (!(stream instanceof ReadableStream)) return;
	const decoder = new TextDecoder();
	let pending = "";
	const writeLines = (text: string, flush = false) => {
		pending += text;
		const lines = pending.split("\n");
		pending = flush ? "" : (lines.pop() ?? "");
		for (const line of flush ? lines.filter(Boolean) : lines) {
			sink.write(`[${label}] ${line}\n`);
		}
	};
	for await (const chunk of stream as ReadableStream<Uint8Array>) {
		writeLines(decoder.decode(chunk, { stream: true }));
	}
	writeLines(decoder.decode(), true);
}

/** Wait until the first child's (worktree-effective) route is registered, or it dies. */
async function waitForFirstRoute(first: App) {
	let hostname: string | null = null;
	const startedAt = Date.now();
	while (Date.now() - startedAt < PROXY_STATE_TIMEOUT_MS) {
		const firstChild = children.get(first);
		if (firstChild && (await hasExited(firstChild))) return;

		// `portless get` needs the proxy state too, so this also gates on it.
		hostname ??= await getEffectiveHostname(first.name);
		if (hostname) {
			const list = Bun.spawn([PORTLESS_BIN, "list"], { stdout: "pipe", stderr: "ignore" });
			const [stdout, exitCode] = await Promise.all([new Response(list.stdout).text(), list.exited]);
			if (exitCode === 0 && stdout.includes(`//${hostname}`)) return;
		}
		await Bun.sleep(PROXY_STATE_POLL_MS);
	}
}

/** Worktree-effective hostname for a portless.json app name, via `portless get`. */
async function getEffectiveHostname(name: string) {
	const get = Bun.spawn([PORTLESS_BIN, "get", name], { stdout: "pipe", stderr: "ignore" });
	const [stdout, exitCode] = await Promise.all([new Response(get.stdout).text(), get.exited]);
	if (exitCode !== 0 || !stdout.trim()) return null;
	try {
		return new URL(stdout.trim()).hostname;
	} catch {
		return null;
	}
}

async function hasExited(child: Bun.Subprocess) {
	return await Promise.race([child.exited.then(() => true), Bun.sleep(0).then(() => false)]);
}

async function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;

	const running = [...children.values()].filter((child) => child.exitCode === null && child.signalCode === null);
	for (const child of running) child.kill("SIGINT");
	const allExited = await Promise.race([
		Promise.all(running.map((child) => child.exited)).then(() => true),
		Bun.sleep(5_000).then(() => false),
	]);
	if (!allExited) {
		for (const child of running) child.kill("SIGTERM");
		await Promise.race([Promise.all(running.map((child) => child.exited)), Bun.sleep(2_000)]);
	}
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => {
		void shutdown().finally(() => process.exit(130));
	});
}

main().catch(async (error) => {
	await shutdown();
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
