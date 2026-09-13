import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentCliCommand, nativeCliCommand } from "./current-cli";

test("native commands use bare yello only for the same installed executable", () => {
	const dir = mkdtempSync(join(tmpdir(), "yello-command-"));

	try {
		const executable = join(dir, "installed yello");
		const alias = join(dir, "yello");
		const other = join(dir, "old-yello");
		writeFileSync(executable, "current");
		writeFileSync(other, "old");
		symlinkSync(executable, alias);
		expect(nativeCliCommand(executable, "/$bunfs/root/index.js", alias)).toBe("yello");
		expect(nativeCliCommand(executable, "/$bunfs/root/index.js", null)).toBe(
			currentCliCommand(executable, "/$bunfs/root/index.js"),
		);
		expect(nativeCliCommand(executable, "/$bunfs/root/index.js", other)).toBe(
			currentCliCommand(executable, "/$bunfs/root/index.js"),
		);
		expect(nativeCliCommand(executable, "/source/index.ts", alias)).toBe(
			currentCliCommand(executable, "/source/index.ts"),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
