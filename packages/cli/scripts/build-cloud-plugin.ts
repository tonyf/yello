import { cp, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

/** A separate upload package; native lifecycle hooks and runtime binaries are never copied. */
export async function buildCloudPlugin(packageRoot: string, destination: string) {
	const source = resolve(packageRoot, "plugin-cloud");
	const requested = resolve(destination);
	const output = join(await realpath(dirname(requested)), basename(requested));
	const path = relative(await realpath(source), output);

	if (!path || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)))
		throw new Error("Export outside the cloud plugin source");

	const { version } = z
		.object({ version: z.string() })
		.parse(JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8")));

	await mkdir(output, { recursive: false });

	for (const name of await readdir(source))
		await cp(resolve(source, name), resolve(output, name), { recursive: true, force: false, errorOnExist: true });
	const manifest = JSON.parse(await readFile(resolve(output, "plugin.json"), "utf8"));
	await writeFile(resolve(output, "plugin.json"), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);

	return output;
}

if (import.meta.main) {
	const destination = process.argv[2];

	if (!destination) throw new Error("Pass a new destination directory");
	console.log(await buildCloudPlugin(resolve(import.meta.dir, ".."), destination));
}
