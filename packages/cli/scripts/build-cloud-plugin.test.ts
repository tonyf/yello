import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildCloudPlugin } from "./build-cloud-plugin";

test("cloud export preserves native configuration and excludes local lifecycle files", async () => {
	const root = await mkdtemp(join(tmpdir(), "yello-cloud-export-"));
	const packageRoot = resolve(import.meta.dirname, "..");
	const native = await readFile(join(packageRoot, "plugin/mcp.json"), "utf8");
	const destination = join(root, "cloud");

	try {
		await buildCloudPlugin(packageRoot, destination);
		expect((await readdir(destination)).sort()).toEqual(["assets", "mcp.json", "plugin.json", "skills"]);
		expect(await readFile(join(destination, "mcp.json"), "utf8")).toContain("https://yello.sh/mcp");
		expect(await readFile(join(packageRoot, "plugin/mcp.json"), "utf8")).toBe(native);
		await writeFile(join(destination, "keep.txt"), "user work");
		await expect(buildCloudPlugin(packageRoot, destination)).rejects.toThrow();
		expect(await readFile(join(destination, "keep.txt"), "utf8")).toBe("user work");
		await symlink(join(packageRoot, "plugin-cloud"), join(root, "alias"));
		await expect(buildCloudPlugin(packageRoot, join(root, "alias/export"))).rejects.toThrow("outside");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
