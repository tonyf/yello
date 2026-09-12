import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { type NativeRegistration, readRegistration } from "./registration";
import { claimRegistration } from "./registration-file";

test("legacy registrations preserve a listening owner and replace only a missing socket", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-registration-recovery-"));
	const native = fakeCodexServer();
	const path = join(directory, "registration.json");

	const original: NativeRegistration = {
		version: 1,
		via: "codex",
		contextKey: "codex:one",
		serverUrl: "https://test.example",
		generation: crypto.randomUUID(),
		socket: native.path,
		token: "test-only-token-32-characters-long",
	};

	const replacement = { ...original, generation: crypto.randomUUID() };
	writeFileSync(path, JSON.stringify(original), { mode: 0o600 });

	try {
		await expect(claimRegistration(path, replacement)).rejects.toThrow("live or unverified owner");
		expect(readFileSync(path, "utf8")).toBe(JSON.stringify(original));
		native.close();
		const release = await claimRegistration(path, replacement);

		try {
			expect(readRegistration(path)).toEqual(replacement);
		} finally {
			release();
		}
	} finally {
		native.close();
		rmSync(directory, { recursive: true, force: true });
	}
});
