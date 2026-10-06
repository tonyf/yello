import { expect, test } from "bun:test";
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PrivacyTarget } from "../src/lib/privacy/platform";
import { buildPluginPackage } from "./build-plugin-package";

const packageRoot = resolve(import.meta.dir, "..");

test("portable export preserves native source, complete runtime pins, and an existing destination", async () => {
	const root = await mkdtemp(join(tmpdir(), "yello-portable-"));
	const source = join(root, "source");
	const destination = join(root, "yello");

	try {
		await cp(join(packageRoot, "skill"), join(source, "skill"), { recursive: true });
		await cp(join(packageRoot, "plugin"), join(source, "plugin"), { recursive: true });
		const { version } = JSON.parse(await readFile(join(source, "plugin/plugin.json"), "utf8"));

		const checksum = PrivacyTarget.options
			.map(
				(target) =>
					`${"a".repeat(64)}  yello-v${version}-${target}.${target.startsWith("windows-") ? "zip" : "tar.gz"}`,
			)
			.join("\n");

		await writeFile(join(source, "skill/runtime/SHA256SUMS"), checksum);
		expect(await buildPluginPackage(source, destination)).toBe(destination);
		expect(await readFile(join(destination, "runtime/SHA256SUMS"), "utf8")).toBe(checksum);
		expect(await readFile(join(destination, "hooks/codex.json"), "utf8")).toBe(
			await readFile(join(source, "skill/hooks/codex.json"), "utf8"),
		);
		expect(await readFile(join(destination, "skills/yello-setup/SKILL.md"), "utf8")).toContain("name: yello-setup");
		await expect(readFile(join(source, "skill/plugin.json"), "utf8")).rejects.toThrow();
		await writeFile(join(destination, "keep.txt"), "user work");
		await expect(buildPluginPackage(source, destination)).rejects.toThrow();
		expect(await readFile(join(destination, "keep.txt"), "utf8")).toBe("user work");
		await writeFile(join(source, "skill/runtime/SHA256SUMS"), "invalid manifest");
		await expect(buildPluginPackage(source, join(root, "invalid"))).rejects.toThrow("checksum");
		await expect(readFile(join(root, "invalid/plugin.json"), "utf8")).rejects.toThrow();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test.each(["nested", "symlink", "portable"])(
	"portable export rejects a %s source destination before writing",
	async (kind) => {
		const root = await mkdtemp(join(tmpdir(), "yello-portable-contained-"));
		const source = join(root, "source");

		try {
			await cp(join(packageRoot, "skill"), join(source, "skill"), { recursive: true });
			await cp(join(packageRoot, "plugin"), join(source, "plugin"), { recursive: true });
			const { version } = JSON.parse(await readFile(join(source, "plugin/plugin.json"), "utf8"));

			const checksums = PrivacyTarget.options
				.map(
					(target) =>
						`${"a".repeat(64)}  yello-v${version}-${target}.${target.startsWith("windows-") ? "zip" : "tar.gz"}`,
				)
				.join("\n");

			await writeFile(join(source, "skill/runtime/SHA256SUMS"), checksums);
			const input = join(source, kind === "portable" ? "plugin" : "skill");
			const before = (await readdir(input, { recursive: true })).sort();
			const alias = join(root, "alias");

			if (kind === "symlink") await symlink(join(source, "skill"), alias, "dir");

			const destination = join(kind === "symlink" ? alias : input, "export");

			await expect(buildPluginPackage(source, destination)).rejects.toThrow("outside the plugin source");
			expect((await readdir(input, { recursive: true })).sort()).toEqual(before);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
