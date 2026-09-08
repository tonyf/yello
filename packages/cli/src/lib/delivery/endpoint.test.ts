import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalSocketPath, endpointKey } from "./endpoint";

test("canonical socket paths resolve existing parents and dangling final symlinks", () => {
	const root = mkdtempSync(join(tmpdir(), "yello-endpoint-"));
	try {
		mkdirSync(join(root, "actual"));
		symlinkSync("actual", join(root, "alias"));
		symlinkSync("../absent/socket", join(root, "actual", "link"));
		expect(canonicalSocketPath(join(root, "alias", "missing", "socket"))).toBe(
			join(canonicalSocketPath(root), "actual", "missing", "socket"),
		);
		expect(canonicalSocketPath(join(root, "alias", "link"))).toBe(
			join(canonicalSocketPath(root), "absent", "socket"),
		);
		expect(endpointKey({ harness: "codex", threadId: "thread", socketPath: join(root, "alias", "link") })).toBe(
			`codex|${canonicalSocketPath(root)}/absent/socket|thread`,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
test("socket inode is never passed to realpath", async () => {
	const root = mkdtempSync(join(tmpdir(), "yello-socket-"));
	const socket = join(root, "socket");
	const listener = Bun.listen({ unix: socket, socket: { data() {} } });
	try {
		expect(canonicalSocketPath(socket)).toBe(join(canonicalSocketPath(root), "socket"));
	} finally {
		listener.stop(true);
		rmSync(root, { recursive: true, force: true });
	}
});
test("endpoint keys follow the exact native grammar", () => {
	expect(endpointKey({ harness: "codex", threadId: "thread", socketPath: null })).toBe("codex|-|thread");
	expect(endpointKey({ harness: "claude", sessionId: "session" })).toBe("claude|session");
});

test("parent traversal follows symlinks before dot-dot and permits repeated noncyclic aliases", () => {
	const root = mkdtempSync(join(tmpdir(), "yello-symlink-parent-"));
	try {
		mkdirSync(join(root, "actual", "deep"), { recursive: true });
		symlinkSync("actual/deep", join(root, "alias"));
		expect(canonicalSocketPath(`${root}/alias/../socket`)).toBe(join(canonicalSocketPath(root), "actual", "socket"));
		symlinkSync(".", join(root, "self"));
		expect(canonicalSocketPath(`${root}/self/self/socket`)).toBe(join(canonicalSocketPath(root), "socket"));
		symlinkSync("loop", join(root, "loop"));
		expect(() => canonicalSocketPath(join(root, "loop"))).toThrow(
			expect.objectContaining({ code: "native_config_invalid" }),
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
