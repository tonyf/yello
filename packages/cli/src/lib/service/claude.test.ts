import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type WakeupBinding, WakeupStore } from "@/lib/codex/store";
import type { AgentRuntime } from "@/lib/runtime";
import { claimAuthorizedClaudeBatch } from "./claude";
import { contextHash } from "./remote";

test("Claude authorizes at its current checkpoint and rechecks pause after the read", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-claude-checkpoint-"));
	const store = new WakeupStore(directory);
	const config: WakeupBinding = {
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
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});
