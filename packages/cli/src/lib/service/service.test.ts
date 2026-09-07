import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { type DeliveryBinding, DeliveryStore } from "@/lib/service/store";
import { acknowledgeClaude, claimClaudeBatch, runClaudeCollector } from "./claude";
import {
	assertInstallationMatches,
	installManifest,
	installServiceManifest,
	startService,
	stopService,
	waitForServiceHealth,
} from "./daemon";
import { recordSession } from "./sessions";
import { recordWorkerFailure } from "./worker";

const directories: string[] = [];
afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function temp() {
	const directory = mkdtempSync(join(tmpdir(), "yello-service-"));
	directories.push(directory);
	return directory;
}
const config: DeliveryBinding = {
	version: 2,
	source: {
		kind: "chat",
		id: "30000000-0000-4000-8000-000000000001",
		generation: "40000000-0000-4000-8000-000000000001",
	},
	harness: "claude",
	name: "review",
	serverUrl: "https://example.test",
	agentId: "agent",
	authAgentId: "auth",
	handle: "owner/reviewer",
	agentName: "Reviewer",
	threadId: "session-one",
	taskTitle: "Review",
	cwd: "/tmp",
	socket: "claude:host",
	scope: { chatId: "30000000-0000-4000-8000-000000000001" },
	scopeTitle: "Chat",
	enabled: true,
	approvedAt: "now",
	sessionKey: "claude:session-one",
};

test.each([
	"launchctl bootstrap",
	"systemctl daemon-reload",
	"systemctl enable",
])("rolls back a new manifest after %s fails", async (command) => {
	const path = join(temp(), "service.conf");
	const setup = async () => {
		expect(readFileSync(path, "utf8")).toBe("manifest");
		throw new Error(command);
	};
	await expect(installServiceManifest(path, "manifest", setup)).rejects.toThrow(command);
	expect(existsSync(path)).toBe(false);
	writeFileSync(path, "manifest");
	await expect(installServiceManifest(path, "manifest", setup)).rejects.toThrow(command);
	expect(readFileSync(path, "utf8")).toBe("manifest");
});

test.each([
	"session_route_changed",
	"session_not_found",
	"source_generation_mismatch",
	"identity_mismatch",
	"cursor_expired",
])("pauses terminal worker error %s without altering its checkpoint", (code) => {
	const store = new DeliveryStore(temp());
	try {
		store.create(config, "7");
		store.finalizeRoute(config.name, config.source, "7");
		recordWorkerFailure(store, config.name, new CliError("Repair needed", code));
		expect(store.get(config.name)).toMatchObject({
			config: { enabled: false },
			journal: { lastError: code, nextSeqNum: "7" },
		});
	} finally {
		store.close();
	}
});

test("keeps temporary network, rate-limit, and occupied-lease failures eligible for retry", () => {
	const store = new DeliveryStore(temp());
	try {
		store.create(config, "0");
		store.finalizeRoute(config.name, config.source, "0");
		for (const error of [
			new TypeError("offline"),
			new CliError("busy", "http_429", 429),
			new CliError("offline", "http_503", 503),
			new CliError("busy", "codex_bridge_running"),
		]) {
			recordWorkerFailure(store, config.name, error);
			expect(store.get(config.name).config.enabled).toBe(true);
		}
	} finally {
		store.close();
	}
});

test("route conflicts preserve existing consent, including when enabling a paused duplicate", () => {
	const store = new DeliveryStore(temp());
	try {
		store.create(config, "0");
		store.finalizeRoute(config.name, config.source, "0");
		expect(() => store.create({ ...config, name: "other", threadId: "session-two" }, "0")).toThrow("Pause review");
		store.create({ ...config, name: "other", threadId: "session-two", enabled: false }, "0");
		store.finalizeRoute("other", config.source, "0");
		expect(() => store.setEnabled("other", true)).toThrow("Pause review");
		expect(store.get("other").config.enabled).toBe(false);
		store.setEnabled("review", false);
		store.setEnabled("other", true);
		expect(store.get("other").config.enabled).toBe(true);
	} finally {
		store.close();
	}
});

test("a reused session with changed identity or directory pauses its approved route", () => {
	const store = new DeliveryStore(temp());
	try {
		const session = {
			harness: "claude" as const,
			threadId: config.threadId,
			serverUrl: config.serverUrl,
			agentId: config.agentId,
			authAgentId: config.authAgentId,
			handle: config.handle,
			agentName: config.agentName,
			cwd: config.cwd,
			sessionKey: config.sessionKey ?? "",
		};
		const first = store.registerSession(session);
		store.create(config, "4");
		store.finalizeRoute(config.name, config.source, "4");
		expect(store.registerSession(session).id).toBe(first.id);
		expect(store.get(config.name).config.enabled).toBe(true);
		store.registerSession({ ...session, cwd: "/elsewhere" });
		expect(store.get(config.name).config.enabled).toBe(false);
		expect(store.get(config.name).journal.nextSeqNum).toBe("4");
		expect(store.sessions()[0]?.hostId).toBe(store.hostId());
	} finally {
		store.close();
	}
});

test("Claude hook claim is durable and throttled without advancing the checkpoint", () => {
	const directory = temp();
	const store = new DeliveryStore(directory);
	const other = new DeliveryStore(directory);
	try {
		store.create(config, "5");
		store.finalizeRoute(config.name, config.source, "5");
		const { journal } = store.get(config.name);
		journal.pending = { batchId: "batch", events: [], nextSeqNum: "8", phase: "prepared" };
		store.saveJournal(config.name, journal);
		expect(claimClaudeBatch(store, config.name)?.batchId).toBe("batch");
		expect(claimClaudeBatch(other, config.name)).toBeNull();
		expect(other.get(config.name).journal.nextSeqNum).toBe("5");
		expect(other.get(config.name).journal.pending?.batchId).toBe("batch");
	} finally {
		store.close();
		other.close();
	}
});

test("Claude collector preserves an unacknowledged batch without fetching or starting turns", async () => {
	const store = new DeliveryStore(temp());
	const controller = new AbortController();
	let calls = 0;
	try {
		store.create(config, "0");
		store.finalizeRoute(config.name, config.source, "0");
		const { journal } = store.get(config.name);
		journal.pending = { batchId: "pending", events: [], nextSeqNum: "4", phase: "prepared" };
		store.saveJournal(config.name, journal);
		const runtime = {
			agent: { id: config.agentId },
			authAgentId: config.authAgentId,
			serverUrl: config.serverUrl,
			api: {
				eventStream: () => {
					calls++;
					throw new Error("Must not fetch");
				},
			},
		} as unknown as AgentRuntime;
		const timer = setTimeout(() => controller.abort(), 20);
		await runClaudeCollector(store, config.name, runtime, controller.signal);
		clearTimeout(timer);
		expect(calls).toBe(0);
		expect(store.get(config.name).journal.pending?.batchId).toBe("pending");
	} finally {
		store.close();
	}
});

test("user-service manifests preserve executable arguments without shell interpolation", () => {
	const args = ["/tmp/a & b/bun", "/tmp/entry.ts", "service", "run"];
	expect(installManifest("darwin", args, "/tmp/config")).toContain("/tmp/a &amp; b/bun");
	expect(installManifest("linux", args, "/tmp/100% config")).toContain(
		'Environment="YELLO_CONFIG_DIR=/tmp/100%% config"',
	);
	expect(() => installManifest("win32", args, "/tmp")).toThrow();
});

test("real daemon start is idempotent and stop removes its socket", async () => {
	const directory = temp();
	const env = { ...process.env, YELLO_CONFIG_DIR: directory };
	const entry = join(import.meta.dir, "../../index.ts");
	async function cli(...args: string[]) {
		const child = Bun.spawn([process.execPath, entry, "service", ...args], { env, stdout: "pipe", stderr: "pipe" });
		const stdout = await new Response(child.stdout).text();
		const stderr = await new Response(child.stderr).text();
		expect(await child.exited, `${stdout} ${stderr}`).toBe(0);
		return JSON.parse(stdout).data;
	}
	const saved = new DeliveryStore(join(directory, "codex"));
	saved.create({ ...config, enabled: false }, "0");
	saved.close();
	const raw = new Database(join(directory, "codex", "wakeups.sqlite"));
	const badConfig = JSON.stringify({ ...config, name: "broken" });
	const badJournal = '{"nextSeqNum":"not-a-position"}';
	raw.query("INSERT INTO bindings VALUES (?,?,?)").run("broken", badConfig, badJournal);
	raw.query("INSERT INTO bindings VALUES (?,?,?)").run("malformed", "{broken", "{broken");
	raw.close();

	try {
		const first = await cli("start");
		const second = await cli("start");
		expect(first.running).toBe(true);
		expect(second.pid).toBe(first.pid);
		const status = await cli("status");
		expect(status.service.running).toBe(true);
		expect(status.invalidRoutes.map((row: { name: string }) => row.name)).toEqual(["broken", "malformed"]);
		expect(status.routes.map((row: { name: string }) => row.name)).toEqual([config.name]);
		const preserved = new Database(join(directory, "codex", "wakeups.sqlite"));
		expect(preserved.query("SELECT config,journal FROM bindings WHERE name = ?").get("broken")).toEqual({
			config: badConfig,
			journal: badJournal,
		});
		preserved.close();
		await cli("stop");
		expect((await cli("status")).service.running).toBe(false);
	} finally {
		await cli("stop");
	}
}, 20000);

test("only the owning Claude session can acknowledge the exact delivered batch", async () => {
	const keys = [
		"YELLO_CONFIG_DIR",
		"YELLO_SERVER_URL",
		"CLAUDE_CODE_SESSION_ID",
		"CODEX_THREAD_ID",
		"YELLO_AGENT_SESSION",
	];
	const previous = { ...process.env };
	for (const key of keys) delete process.env[key];
	process.env.YELLO_CONFIG_DIR = temp();
	process.env.YELLO_SERVER_URL = config.serverUrl;
	process.env.CLAUDE_CODE_SESSION_ID = config.threadId;
	const storage = new FileAgentStorage();
	const key = `claude:${config.threadId}`;
	await storage.setAgentConnection(config.authAgentId, {
		agentId: config.authAgentId,
		hostId: "host",
		providerName: "Yello",
		issuer: config.serverUrl,
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [],
		createdAt: Date.now(),
	});
	storage.setSession(key, config.authAgentId, config.serverUrl);
	const saved = storage.getSession(key, config.serverUrl);
	if (!saved) throw new Error("Missing fixture binding");
	storage.refreshIdentity({ kind: "agent-session", key, source: "claude" }, config.serverUrl, saved, {
		handle: config.handle,
		name: config.agentName,
		kind: "ephemeral",
		profileId: config.agentId,
	});
	const store = new DeliveryStore();
	const originalCwd = process.cwd();
	recordSession("claude", config.threadId, originalCwd);
	try {
		store.create({ ...config, cwd: originalCwd }, "2");
		store.finalizeRoute(config.name, config.source, "2");
		const { journal } = store.get(config.name);
		journal.pending = { batchId: "exact", events: [], phase: "prepared", nextSeqNum: "8" };
		store.saveJournal(config.name, journal);
		expect(() => acknowledgeClaude(config.name, "exact")).toThrow("Batch does not match");
		claimClaudeBatch(store, config.name);
		process.env.CLAUDE_CODE_SESSION_ID = "wrong-session";
		expect(() => acknowledgeClaude(config.name, "exact")).toThrow("owning Claude Code session");
		process.env.CLAUDE_CODE_SESSION_ID = config.threadId;
		expect(() => acknowledgeClaude(config.name, "wrong-batch")).toThrow("Batch does not match");
		expect(store.get(config.name).journal.nextSeqNum).toBe("2");
		process.chdir(temp());
		expect(acknowledgeClaude(config.name, "exact").nextSeqNum).toBe("8");
		expect(store.get(config.name).config.enabled).toBe(true);
		expect(store.sessions()[0]?.cwd).toBe(originalCwd);
		expect(store.get(config.name).journal.pending).toBeNull();
	} finally {
		store.close();
		process.chdir(originalCwd);
		for (const key of keys) {
			if (previous[key] === undefined) delete process.env[key];
			else process.env[key] = previous[key];
		}
	}
});

test("missing health falls back to the service manager and propagates failure", async () => {
	let stopped = false;
	expect(
		await stopService({
			request: async () => null,
			isRunning: () => false,
			stopInstalled: async () => {
				stopped = true;
			},
		}),
	).toEqual({ running: false });
	expect(stopped).toBe(true);
	await expect(
		stopService({
			request: async () => null,
			isRunning: () => false,
			stopInstalled: async () => {
				throw new Error("manager refused");
			},
		}),
	).rejects.toThrow("manager refused");
});

test("missing socket reports an active daemon even after the manager stops", async () => {
	let stopped = false;
	await expect(
		stopService({
			request: async () => null,
			stopInstalled: async () => {
				stopped = true;
			},
			isRunning: () => {
				expect(stopped).toBe(true);
				return true;
			},
		}),
	).rejects.toMatchObject({ code: "service_stop_unconfirmed" });
});

test("lost daemon socket cannot produce a successful stop", async () => {
	const directory = temp();
	const env = { ...process.env, YELLO_CONFIG_DIR: directory };
	const entry = join(import.meta.dir, "../../index.ts");
	const daemon = Bun.spawn([process.execPath, entry, "service", "run"], { env, stdout: "ignore", stderr: "pipe" });
	const socket = join(directory, "service", "control.sock");
	async function stop() {
		const child = Bun.spawn([process.execPath, entry, "service", "stop"], { env, stdout: "pipe", stderr: "pipe" });
		const stdout = await new Response(child.stdout).text();
		const stderr = await new Response(child.stderr).text();
		return { exit: await child.exited, output: stdout + stderr };
	}
	try {
		await waitForServiceHealth(async () => {
			try {
				return await (await fetch("http://localhost/health", { unix: socket })).json();
			} catch {
				return null;
			}
		});
		unlinkSync(socket);
		const result = await stop();
		expect(result.exit).not.toBe(0);
		expect(result.output).toContain("service_stop_unconfirmed");
		expect(daemon.exitCode).toBeNull();
	} finally {
		daemon.kill("SIGTERM");
		await daemon.exited;
	}
	const absent = await stop();
	expect(absent.exit, absent.output).toBe(0);
	expect(JSON.parse(absent.output).data).toEqual({ running: false });
}, 15000);

test("rejects mismatched installed manifests instead of starting an unmanaged daemon", async () => {
	const path = join(temp(), "service.conf");
	writeFileSync(path, "old executable");
	await expect(assertInstallationMatches(path, "new executable")).rejects.toMatchObject({
		code: "service_install_exists",
	});
	expect(readFileSync(path, "utf8")).toBe("old executable");
});

test("manager acceptance requires health and unloads a failed new installation before removing its manifest", async () => {
	const path = join(temp(), "service.conf");
	let rolledBack = false;
	await expect(
		installServiceManifest(
			path,
			"manifest",
			async () => {
				await waitForServiceHealth(async () => null, 1);
			},
			async () => {
				expect(existsSync(path)).toBe(true);
				rolledBack = true;
			},
		),
	).rejects.toMatchObject({ code: "service_start_failed" });
	expect(rolledBack).toBe(true);
	expect(existsSync(path)).toBe(false);
	expect(await waitForServiceHealth(async () => ({ running: true, pid: 1, workers: [] }), 1)).toMatchObject({
		running: true,
	});
});

test("service aliases identify their command and pretty status exposes legacy migration", async () => {
	const directory = temp();
	const store = new DeliveryStore(join(directory, "codex"));
	store.create(config, "0");
	store.finalizeRoute(config.name, config.source, "0");
	async function cli(...args: string[]) {
		const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../index.ts"), ...args], {
			env: { ...process.env, YELLO_CONFIG_DIR: directory },
			stdout: "pipe",
			stderr: "pipe",
		});
		const stdout = await new Response(child.stdout).text();
		const stderr = await new Response(child.stderr).text();
		expect(await child.exited, stderr).toBe(0);
		return stdout;
	}
	try {
		expect(JSON.parse(await cli("service", "pause", config.name, "--no-pretty")).command).toBe("service.pause");
		expect(JSON.parse(await cli("service", "enable", config.name, "--no-pretty")).command).toBe("service.enable");
		const { journal } = store.get(config.name);
		journal.pending = { batchId: "pending", phase: "uncertain", events: [], nextSeqNum: "2" };
		store.saveJournal(config.name, journal);
		expect(JSON.parse(await cli("service", "resolve", config.name, "--delivered", "--no-pretty")).command).toBe(
			"service.resolve",
		);
		const db = new Database(join(directory, "codex", "wakeups.sqlite"));
		db.query("UPDATE bindings SET config = ? WHERE name = ?").run(
			JSON.stringify({ ...config, version: 1 }),
			config.name,
		);
		db.close();
		const pretty = await cli("codex", "status", "--pretty");
		expect(pretty).toContain(`${config.name}: migration required`);
		expect(pretty).toContain("yello service migrate");
		expect(pretty).not.toContain("No Yello wakeup connections");
	} finally {
		store.close();
	}
});

test("validates an existing installation even when its control socket is healthy", async () => {
	let requested = false;
	await expect(
		startService({
			request: async () => {
				requested = true;
				return { running: true, pid: 1, workers: [] };
			},
			checkInstallation: async () => {
				throw new CliError("Different executable", "service_install_exists");
			},
		}),
	).rejects.toMatchObject({ code: "service_install_exists" });
	expect(requested).toBe(false);
});
test("removes a failed new manifest even when manager rollback fails, preserving both errors", async () => {
	const path = join(temp(), "service.conf");
	const setupError = new Error("setup failed"),
		cleanupError = new Error("rollback failed");
	try {
		await installServiceManifest(
			path,
			"manifest",
			async () => {
				throw setupError;
			},
			async () => {
				throw cleanupError;
			},
		);
		throw new Error("Expected failure");
	} catch (error) {
		expect(error).toBeInstanceOf(AggregateError);
		expect((error as AggregateError).errors).toEqual([setupError, cleanupError]);
		expect((error as Error).message).toContain("setup failed");
		expect((error as Error).message).toContain("rollback failed");
	}
	expect(existsSync(path)).toBe(false);
});
test("installed managers route stdout and stderr to the advertised service log", () => {
	const directory = "/tmp/config & 100% space";
	const mac = installManifest("darwin", ["/bin/yello"], directory);
	expect(mac).toContain("<key>StandardOutPath</key><string>/tmp/config &amp; 100% space/service/service.log</string>");
	expect(mac).toContain("<key>StandardErrorPath</key>");
	const linux = installManifest("linux", ["/bin/yello"], directory);
	expect(linux).toContain("StandardOutput=append:/tmp/config & 100%% space/service/service.log\n");
	expect(linux).toContain("StandardError=append:/tmp/config & 100%% space/service/service.log\n");
});
