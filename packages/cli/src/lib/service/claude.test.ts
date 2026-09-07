import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { type DeliveryBinding, DeliveryStore } from "@/lib/service/store";
import { claimAuthorizedClaudeBatch, runClaudeCollector } from "./claude";
import { contextHash } from "./remote";

test("Claude authorizes at its current checkpoint and rechecks pause after the read", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-claude-checkpoint-"));
	const store = new DeliveryStore(directory);
	const config: DeliveryBinding = {
		version: 2,
		source: { kind: "chat", id: crypto.randomUUID(), generation: crypto.randomUUID() },
		name: "route",
		harness: "claude",
		serverUrl: "https://example.test",
		agentId: "agent",
		authAgentId: "auth",
		handle: "owner/agent",
		agentName: "Agent",
		threadId: "session",
		taskTitle: "Task",
		cwd: "/project",
		socket: "claude:host",
		scope: { chatId: "" },
		scopeTitle: "Chat",
		enabled: true,
		approvedAt: "now",
	};
	config.scope = { chatId: config.source.id };
	config.remote = {
		id: crypto.randomUUID(),
		token: "a".repeat(64),
		hostId: store.hostId(),
		harness: "claude",
		sessionId: config.threadId,
		contextHash: contextHash(config),
	};
	let pause = false;
	const runtime = {
		agent: { id: config.agentId },
		authAgentId: config.authAgentId,
		serverUrl: config.serverUrl,
		api: {
			events: async (...[scope, after, source, remote]: Parameters<AgentRuntime["api"]["events"]>) => {
				expect(scope).toEqual(config.scope);
				expect(after).toBe("9007199254740993");
				expect(source).toEqual(config.source);
				expect(remote).toEqual(config.remote);
				if (pause) store.setEnabled(config.name, false);
			},
		},
	} as unknown as AgentRuntime;
	try {
		store.create(config, "0");
		store.finalizeRoute(config.name, config.source, "0");
		const { journal } = store.get(config.name);
		journal.nextSeqNum = "9007199254740993";
		journal.pending = { batchId: "batch", events: [], nextSeqNum: "9007199254740994", phase: "prepared" };
		store.saveJournal(config.name, journal);
		expect((await claimAuthorizedClaudeBatch(store, config, runtime))?.batchId).toBe("batch");
		expect(store.get(config.name).journal.nextSeqNum).toBe("9007199254740993");
		journal.lastWakeAt = 0;
		store.saveJournal(config.name, journal);
		pause = true;
		expect(await claimAuthorizedClaudeBatch(store, config, runtime)).toBeNull();
		expect(store.get(config.name).journal.lastWakeAt).toBe(0);
		store.setEnabled(config.name, true);
		runtime.api.events = async () => {
			throw new CliError("Revoked", "http_403", 403);
		};
		await expect(claimAuthorizedClaudeBatch(store, config, runtime)).rejects.toMatchObject({ code: "http_403" });
		expect(store.get(config.name)).toMatchObject({
			config: { enabled: false },
			journal: { lastError: "http_403", pending: { batchId: "batch" }, nextSeqNum: "9007199254740993" },
		});
		store.setEnabled(config.name, true);
		runtime.api.events = async () => {
			throw new CliError("Unavailable", "http_503", 503);
		};
		await expect(claimAuthorizedClaudeBatch(store, config, runtime)).rejects.toMatchObject({ code: "http_503" });
		expect(store.get(config.name).config.enabled).toBe(true);
		const clean = store.get(config.name).journal;
		clean.pending = null;
		store.saveJournal(config.name, clean);
		const delays: number[] = [];
		const abort = new AbortController();
		runtime.api.eventStream = async function* () {
			yield* [];
		};
		await runClaudeCollector(store, config.name, runtime, abort.signal, {
			random: () => 0,
			wait: async (delay) => {
				delays.push(delay);
				if (delays.length === 9) abort.abort();
			},
		});
		expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
		const resetDelays: number[] = [];
		const resetAbort = new AbortController();
		let attempts = 0;
		runtime.api.eventStream = async function* (_scope, from) {
			attempts++;
			if (attempts === 3)
				yield {
					version: 2,
					source: config.source,
					fromSeqNum: from ?? "0",
					nextSeqNum: from ?? "0",
					events: [],
					hasMore: false,
				};
		};
		await runClaudeCollector(store, config.name, runtime, resetAbort.signal, {
			random: () => 0.5,
			wait: async (delay) => {
				resetDelays.push(delay);
				if (resetDelays.length === 4) resetAbort.abort();
			},
		});
		expect(resetDelays).toEqual([562, 1125, 562, 562]);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});
