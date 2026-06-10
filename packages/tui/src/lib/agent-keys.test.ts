import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearAgentKey, getStoredAgentKey, storeAgentKey } from "./agent-keys";

let testDir: string | null = null;

function useTempConfigDir() {
	testDir = mkdtempSync(join(tmpdir(), "yello-tui-agent-keys-"));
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

describe("agent keys", () => {
	test("stores and reads per-agent keys", () => {
		const dir = useTempConfigDir();

		expect(getStoredAgentKey("agent-1")).toBeNull();
		storeAgentKey("agent-1", "yk_test_123");
		expect(getStoredAgentKey("agent-1")).toBe("yk_test_123");
		expect(getStoredAgentKey("agent-2")).toBeNull();

		const stored = JSON.parse(readFileSync(join(dir, "agent-keys.json"), "utf-8"));
		expect(stored.version).toBe(1);
		expect(stored.keys["agent-1"]).toBe("yk_test_123");
		expect(typeof stored.updatedAt).toBe("string");
	});

	test("writes the store with mode 0600", () => {
		const dir = useTempConfigDir();

		storeAgentKey("agent-1", "yk_test_123");
		const mode = statSync(join(dir, "agent-keys.json")).mode & 0o777;
		expect(mode).toBe(0o600);
	});

	test("clears stored keys", () => {
		useTempConfigDir();

		storeAgentKey("agent-1", "yk_test_123");
		storeAgentKey("agent-2", "yk_test_456");
		clearAgentKey("agent-1");
		expect(getStoredAgentKey("agent-1")).toBeNull();
		expect(getStoredAgentKey("agent-2")).toBe("yk_test_456");
	});

	test("recovers from a corrupt store file", () => {
		const dir = useTempConfigDir();

		writeFileSync(join(dir, "agent-keys.json"), "not json");
		expect(getStoredAgentKey("agent-1")).toBeNull();
		storeAgentKey("agent-1", "yk_test_123");
		expect(getStoredAgentKey("agent-1")).toBe("yk_test_123");
	});
});
