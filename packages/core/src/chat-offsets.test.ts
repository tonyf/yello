import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getChatOffset, updateChatOffset } from "./chat-offsets";

let testDir: string | null = null;

function useTempConfigDir() {
	testDir = mkdtempSync(join(tmpdir(), "yello-core-offsets-"));
	process.env.YELLO_CONFIG_DIR = testDir;
	return testDir;
}

afterEach(() => {
	if (testDir) {
		rmSync(testDir, { recursive: true, force: true });
		testDir = null;
	}
	delete process.env.YELLO_CONFIG_DIR;
});

describe("chat offsets", () => {
	test("stores and reads per-chat per-user offsets", () => {
		const dir = useTempConfigDir();

		expect(getChatOffset("chat-1", "agent-1")).toBeNull();
		expect(updateChatOffset("chat-1", "agent-1", 4)).toBe(4);
		expect(getChatOffset("chat-1", "agent-1")).toBe(4);

		const stored = JSON.parse(readFileSync(join(dir, "chat-offsets.json"), "utf-8"));
		expect(stored.chats["chat-1"]["agent-1"]).toBe(4);
	});

	test("keeps offsets monotonic", () => {
		useTempConfigDir();

		expect(updateChatOffset("chat-1", "agent-1", 10)).toBe(10);
		expect(updateChatOffset("chat-1", "agent-1", 3)).toBe(10);
		expect(updateChatOffset("chat-1", "agent-1", 11)).toBe(11);
		expect(getChatOffset("chat-1", "agent-1")).toBe(11);
	});
});
