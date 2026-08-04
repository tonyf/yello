import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	acquireGatewayStartLock,
	classifyGatewayProcess,
	type GatewayProcessIdentity,
	GatewayStateStore,
	gatewayPidPath,
	gatewayProcessIdentityMatches,
	gatewayStartLockPath,
	gatewayStatePath,
	loadGatewayState,
	readGatewayProcessIdentity,
	removeGatewayProcessIdentity,
	writeGatewayProcessIdentity,
} from "./state";

let tempDirs: string[] = [];

function tempDir() {
	const dir = mkdtempSync(join(tmpdir(), "yello-gateway-state-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
	tempDirs = [];
});

describe("gateway state", () => {
	test("round-trips chat state in a working directory", () => {
		const dir = tempDir();
		const store = new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "claude" });

		store.updateChat("chat-1", { sessionId: "session-1", lastSeqNum: 42 });

		const state = loadGatewayState(dir, "agent-user-1");
		expect(state.chats["chat-1"]).toMatchObject({
			runtime: "claude",
			sessionId: "session-1",
			lastSeqNum: 42,
		});
	});

	test("runtime mismatch discards the stored session", () => {
		const dir = tempDir();
		new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "claude" }).updateChat("chat-1", {
			sessionId: "claude-session",
			lastSeqNum: 7,
			pendingReply: {
				content: "prepared reply",
				lastSeqNum: 7,
				sessionId: "claude-session",
			},
		});

		const codexStore = new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "codex" });
		const entry = codexStore.getChat("chat-1");

		expect(entry).toMatchObject({
			runtime: "codex",
			sessionId: null,
			lastSeqNum: 7,
			pendingReply: {
				content: "prepared reply",
				lastSeqNum: 7,
				sessionId: null,
			},
		});
	});

	test("atomic writes leave valid JSON on disk", () => {
		const dir = tempDir();
		const store = new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "claude" });

		for (let index = 0; index < 5; index += 1) {
			store.updateChat("chat-1", { sessionId: `session-${index}`, lastSeqNum: index });
		}

		const raw = readFileSync(gatewayStatePath(dir, "agent-user-1"), "utf-8");
		expect(JSON.parse(raw)).toMatchObject({
			version: 4,
			agentId: "agent-user-1",
		});
	});

	test("persists enough pending reply state to resume after restart", () => {
		const dir = tempDir();
		const store = new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "claude" });
		store.updateChat("chat-1", {
			pendingReply: {
				content: "guarded content",
				lastSeqNum: 9,
				sessionId: "session-1",
			},
		});

		const restarted = new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "claude" });
		expect(restarted.getChat("chat-1")?.pendingReply).toEqual({
			content: "guarded content",
			lastSeqNum: 9,
			sessionId: "session-1",
		});
		expect(restarted.getChat("chat-1")?.lastSeqNum).toBe(-1);
	});

	test("discards and scrubs obsolete state that may contain unguarded replies", () => {
		const dir = tempDir();
		const path = gatewayStatePath(dir, "agent-user-1");
		new GatewayStateStore({ dir, agentId: "agent-user-1", runtime: "claude" }).updateChat("seed", {
			lastSeqNum: 1,
		});
		writeFileSync(
			path,
			JSON.stringify({
				version: 2,
				agentId: "agent-user-1",
				chats: {
					"chat-1": {
						runtime: "claude",
						sessionId: null,
						lastSeqNum: -1,
						pendingReply: {
							clientMessageId: "raw-reply",
							content: "unguarded secret",
							guarded: false,
							lastSeqNum: 3,
							sessionId: null,
						},
						updatedAt: new Date().toISOString(),
					},
				},
			}),
		);

		expect(loadGatewayState(dir, "agent-user-1").chats).toEqual({});
		expect(readFileSync(path, "utf-8")).not.toContain("unguarded secret");
	});

	test("migrates version 3 state and removes the obsolete client message id", () => {
		const dir = tempDir();
		const path = gatewayStatePath(dir, "agent-user-1");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(
			path,
			JSON.stringify({
				version: 3,
				agentId: "agent-user-1",
				chats: {
					"chat-1": {
						runtime: "claude",
						sessionId: "session-1",
						lastSeqNum: 8,
						pendingReply: {
							clientMessageId: "obsolete-id",
							content: "prepared reply",
							lastSeqNum: 8,
							sessionId: "session-1",
						},
						updatedAt: "2026-08-03T00:00:00.000Z",
					},
				},
			}),
		);

		expect(loadGatewayState(dir, "agent-user-1")).toMatchObject({
			version: 4,
			chats: {
				"chat-1": {
					pendingReply: {
						content: "prepared reply",
						lastSeqNum: 8,
						sessionId: "session-1",
					},
				},
			},
		});
		expect(readFileSync(path, "utf-8")).not.toContain("clientMessageId");
	});

	test("rejects a reused pid when the process start identity changed", () => {
		const identity: GatewayProcessIdentity = {
			version: 1,
			pid: 123,
			agentId: "agent-user-1",
			workdir: "/tmp/work-a",
			command: "bun yello gateway agent claude",
			processStartedAt: "Sat Jul 12 10:00:00 2026",
			startedAt: "2026-07-12T14:00:00.000Z",
		};
		expect(
			gatewayProcessIdentityMatches(
				identity,
				{
					command: identity.command,
					processStartedAt: "Sat Jul 12 11:00:00 2026",
					workdir: identity.workdir,
				},
				identity.agentId,
				identity.workdir,
			),
		).toBe(false);
	});

	test("rejects matching commands from another workdir or agent", () => {
		const identity: GatewayProcessIdentity = {
			version: 1,
			pid: 123,
			agentId: "agent-user-1",
			workdir: "/tmp/work-a",
			command: "bun yello gateway agent claude",
			processStartedAt: "Sat Jul 12 10:00:00 2026",
			startedAt: "2026-07-12T14:00:00.000Z",
		};
		const evidence = {
			command: identity.command,
			processStartedAt: identity.processStartedAt,
			workdir: "/tmp/work-b",
		};
		expect(gatewayProcessIdentityMatches(identity, evidence, identity.agentId, identity.workdir)).toBe(false);
		expect(
			gatewayProcessIdentityMatches(
				identity,
				{ ...evidence, workdir: identity.workdir },
				"agent-2",
				identity.workdir,
			),
		).toBe(false);
	});

	test("writes versioned process identity with owner-only permissions", () => {
		const dir = tempDir();
		const path = gatewayPidPath(dir, "agent-user-1");
		const identity: GatewayProcessIdentity = {
			version: 1,
			pid: 123,
			agentId: "agent-user-1",
			workdir: dir,
			command: "bun yello gateway agent claude",
			processStartedAt: "Sat Jul 12 10:00:00 2026",
			startedAt: "2026-07-12T14:00:00.000Z",
		};
		writeGatewayProcessIdentity(path, identity);
		expect(readGatewayProcessIdentity(path)).toEqual({ status: "valid", identity });
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(statSync(join(dir, ".yello", "gateway")).mode & 0o777).toBe(0o700);
		expect(() => writeGatewayProcessIdentity(path, { ...identity, pid: 456 })).toThrow();
		expect(readGatewayProcessIdentity(path)).toEqual({ status: "valid", identity });
	});

	test("distinguishes verified, dead, and ambiguous process ownership", () => {
		const identity: GatewayProcessIdentity = {
			version: 1,
			pid: 123,
			agentId: "agent-user-1",
			workdir: "/tmp/work-a",
			command: "bun yello gateway agent claude",
			processStartedAt: "Sat Jul 12 10:00:00 2026",
			startedAt: "2026-07-12T14:00:00.000Z",
		};
		const evidence = {
			command: identity.command,
			processStartedAt: identity.processStartedAt,
			workdir: identity.workdir,
		};
		expect(
			classifyGatewayProcess(identity, {
				alive: true,
				evidence,
				agentId: identity.agentId,
				workdir: identity.workdir,
			}),
		).toBe("verified");
		expect(
			classifyGatewayProcess(identity, {
				alive: false,
				evidence: null,
				agentId: identity.agentId,
				workdir: identity.workdir,
			}),
		).toBe("dead");
		expect(
			classifyGatewayProcess(identity, {
				alive: true,
				evidence: null,
				agentId: identity.agentId,
				workdir: identity.workdir,
			}),
		).toBe("ambiguous");
		expect(
			classifyGatewayProcess(identity, {
				alive: true,
				evidence: { ...evidence, processStartedAt: "Sat Jul 12 11:00:00 2026" },
				agentId: identity.agentId,
				workdir: identity.workdir,
			}),
		).toBe("dead");
		expect(
			classifyGatewayProcess(identity, {
				alive: true,
				evidence: { ...evidence, command: "bun yello gateway agent codex" },
				agentId: identity.agentId,
				workdir: identity.workdir,
			}),
		).toBe("ambiguous");
	});

	test("canonicalizes symlinked workdirs when verifying live ownership", () => {
		const root = tempDir();
		const physical = join(root, "physical");
		const linked = join(root, "linked");
		mkdirSync(physical);
		symlinkSync(physical, linked);
		const identity: GatewayProcessIdentity = {
			version: 1,
			pid: 123,
			agentId: "agent-user-1",
			workdir: physical,
			command: "bun yello gateway agent claude",
			processStartedAt: "Sat Jul 12 10:00:00 2026",
			startedAt: "2026-07-12T14:00:00.000Z",
		};
		expect(
			classifyGatewayProcess(identity, {
				alive: true,
				evidence: {
					command: identity.command,
					processStartedAt: identity.processStartedAt,
					workdir: physical,
				},
				agentId: identity.agentId,
				workdir: linked,
			}),
		).toBe("verified");
	});

	test("distinguishes missing and invalid process identity files", () => {
		const dir = tempDir();
		const path = gatewayPidPath(dir, "agent-user-1");
		expect(readGatewayProcessIdentity(path)).toEqual({ status: "missing" });
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "123\n", { mode: 0o600 });
		expect(readGatewayProcessIdentity(path)).toEqual({ status: "invalid" });
		expect(readFileSync(path, "utf-8")).toBe("123\n");
	});

	test("does not let an exiting process remove a replacement gateway identity", () => {
		const dir = tempDir();
		const path = gatewayPidPath(dir, "agent-user-1");
		const original: GatewayProcessIdentity = {
			version: 1,
			pid: 123,
			agentId: "agent-user-1",
			workdir: dir,
			command: "bun yello gateway agent claude",
			processStartedAt: "Sat Jul 12 10:00:00 2026",
			startedAt: "2026-07-12T14:00:00.000Z",
		};
		const replacement = {
			...original,
			pid: 456,
			processStartedAt: "Sat Jul 12 10:01:00 2026",
			startedAt: "2026-07-12T14:01:00.000Z",
		};
		writeGatewayProcessIdentity(path, replacement);

		expect(removeGatewayProcessIdentity(path, original)).toBe(false);
		expect(readGatewayProcessIdentity(path)).toEqual({ status: "valid", identity: replacement });
		expect(removeGatewayProcessIdentity(path, replacement)).toBe(true);
		expect(existsSync(path)).toBe(false);
	});

	test("serializes gateway starts and releases the reservation", () => {
		const dir = tempDir();
		const path = gatewayStartLockPath(dir, "agent-user-1");
		const release = acquireGatewayStartLock(path);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(() => acquireGatewayStartLock(path)).toThrow("Gateway startup is already in progress");
		release();
		const releaseAgain = acquireGatewayStartLock(path);
		releaseAgain();
	});

	test("serializes gateway starts across independent processes", async () => {
		const dir = tempDir();
		const path = gatewayStartLockPath(dir, "agent-user-1");
		const stateModule = new URL("./state.ts", import.meta.url).href;
		const child = spawn(
			process.execPath,
			[
				"-e",
				`import { acquireGatewayStartLock } from ${JSON.stringify(stateModule)}; acquireGatewayStartLock(${JSON.stringify(path)}); console.log("ready"); setInterval(() => {}, 1000);`,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.stdout.once("data", () => resolve());
		});

		expect(() => acquireGatewayStartLock(path)).toThrow("Gateway startup is already in progress");
		child.kill("SIGTERM");
		await once(child, "exit");
		const release = acquireGatewayStartLock(path);
		release();
	});

	test("does not reclaim an old reservation while its pid is live", () => {
		const dir = tempDir();
		const path = gatewayStartLockPath(dir, "agent-user-1");
		acquireGatewayStartLock(path)();
		writeFileSync(
			path,
			JSON.stringify({ version: 1, token: "stale", pid: process.pid, createdAt: "2020-01-01T00:00:00.000Z" }),
			{ flag: "wx", mode: 0o600 },
		);
		expect(() => acquireGatewayStartLock(path)).toThrow("Gateway startup is already in progress");
	});

	test("fails closed on a malformed startup reservation", () => {
		const dir = tempDir();
		const path = gatewayStartLockPath(dir, "agent-user-1");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "not-json", { mode: 0o600 });
		expect(() => acquireGatewayStartLock(path)).toThrow("Gateway startup reservation is invalid");
		expect(readFileSync(path, "utf-8")).toBe("not-json");
	});
});
