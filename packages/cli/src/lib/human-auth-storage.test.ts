import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";

const cleanup: string[] = [];

afterEach(() => {
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("FileHumanCredentialStorage", () => {
	test("stores independent credentials per server in an owner-only file", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-human-auth-"));
		cleanup.push(root);
		const file = join(root, ".yello", "credentials.json");
		const storage = new FileHumanCredentialStorage(file);

		storage.set("https://one.example", {
			accessToken: "one-token",
			tokenType: "Bearer",
			expiresAt: "2026-09-07T12:00:00.000Z",
		});
		storage.set("https://two.example", {
			accessToken: "two-token",
			tokenType: "Bearer",
			expiresAt: "2026-09-08T12:00:00.000Z",
		});

		expect(storage.get("https://one.example")?.accessToken).toBe("one-token");
		expect(storage.get("https://two.example")?.accessToken).toBe("two-token");
		expect(statSync(join(root, ".yello")).mode & 0o777).toBe(0o700);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(readFileSync(file, "utf8")).not.toContain("server-secret-token");

		storage.delete("https://one.example");
		expect(storage.get("https://one.example")).toBeNull();
		expect(storage.get("https://two.example")?.accessToken).toBe("two-token");
	});
});
