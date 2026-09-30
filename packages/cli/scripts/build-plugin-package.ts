import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { validateManifest } from "./prepare-plugin-runtime";

/** Export a new portable package while preserving the existing native plugin source. */
export async function buildPluginPackage(packageRoot: string, destination: string) {
	const source = join(packageRoot, "skill");
	const portable = join(packageRoot, "plugin");
	const versionSchema = z.object({ name: z.literal("yello"), version: z.string() });
	const manifest = versionSchema.parse(JSON.parse(await readFile(join(portable, "plugin.json"), "utf8")));

	for (const host of [".codex-plugin", ".claude-plugin"]) {
		const overlay = versionSchema.parse(JSON.parse(await readFile(join(source, host, "plugin.json"), "utf8")));

		if (overlay.version !== manifest.version) throw new Error("Portable and native plugin versions must match.");
	}

	// The release preparation step supplies the checksum manifest; no unpinned runtime is exported.
	const checksums = await readFile(join(source, "runtime/SHA256SUMS"), "utf8");

	validateManifest(checksums, manifest.version);
	// Refuse an existing destination so this command cannot overwrite an installed plugin.
	await mkdir(destination, { recursive: false });

	for (const entry of await readdir(source)) {
		await cp(join(source, entry), join(destination, entry), { recursive: true, force: false, errorOnExist: true });
	}

	await cp(join(portable, "plugin.json"), join(destination, "plugin.json"));
	await cp(join(portable, "mcp.json"), join(destination, "mcp.json"));

	return destination;
}

if (import.meta.main) {
	const destination = process.argv[2];

	if (!destination) throw new Error("Pass a new absolute destination directory for the portable Yello package.");
	console.log(await buildPluginPackage(resolve(import.meta.dir, ".."), resolve(destination)));
}
