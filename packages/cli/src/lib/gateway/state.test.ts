import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStateStore, gatewayStatePath, loadGatewayState } from "./state";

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
		const store = new GatewayStateStore({ dir, agentUserId: "agent-user-1", runtime: "claude" });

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
		new GatewayStateStore({ dir, agentUserId: "agent-user-1", runtime: "claude" }).updateChat("chat-1", {
			sessionId: "claude-session",
			lastSeqNum: 7,
		});

		const codexStore = new GatewayStateStore({ dir, agentUserId: "agent-user-1", runtime: "codex" });
		const entry = codexStore.getChat("chat-1");

		expect(entry).toMatchObject({
			runtime: "codex",
			sessionId: null,
			lastSeqNum: 7,
		});
	});

	test("atomic writes leave valid JSON on disk", () => {
		const dir = tempDir();
		const store = new GatewayStateStore({ dir, agentUserId: "agent-user-1", runtime: "claude" });

		for (let index = 0; index < 5; index += 1) {
			store.updateChat("chat-1", { sessionId: `session-${index}`, lastSeqNum: index });
		}

		const raw = readFileSync(gatewayStatePath(dir, "agent-user-1"), "utf-8");
		expect(JSON.parse(raw)).toMatchObject({
			version: 1,
			agentUserId: "agent-user-1",
		});
	});
});
