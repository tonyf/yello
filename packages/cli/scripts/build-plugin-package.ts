import { cp, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { validateManifest } from "./prepare-plugin-runtime";

/** Export a new portable package while preserving the existing native plugin source. */
export async function buildPluginPackage(packageRoot: string, destination: string) {
	const source = join(packageRoot, "skill");
	const portable = join(packageRoot, "plugin");
	const requested = resolve(destination);
	const output = join(await realpath(dirname(requested)), basename(requested));

	for (const input of [source, portable]) {
		const path = relative(await realpath(input), output);

		if (!path || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))) {
			throw new Error("Export destination must be outside the plugin source.");
		}
	}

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
	await mkdir(output, { recursive: false });

	for (const entry of await readdir(source)) {
		await cp(join(source, entry), join(output, entry), { recursive: true, force: false, errorOnExist: true });
	}

	await cp(join(portable, "plugin.json"), join(output, "plugin.json"));
	await cp(join(portable, "mcp.json"), join(output, "mcp.json"));

	return destination;
}

if (import.meta.main) {
	const destination = process.argv[2];

	if (!destination) throw new Error("Pass a new absolute destination directory for the portable Yello package.");
	console.log(await buildPluginPackage(resolve(import.meta.dir, ".."), resolve(destination)));
}
