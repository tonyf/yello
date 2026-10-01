import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { PrivacyTarget } from "../src/lib/privacy/platform";

/** npm packs the same pinned runtime manifest as the Git plugin mirror. */
export async function preparePluginRuntime(packageRoot: string, base = "https://downloads.yello.sh/cli") {
	const { version } = z
		.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) })
		.parse(JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")));

	for (const manifestPath of [
		"plugin/plugin.json",
		"skill/.codex-plugin/plugin.json",
		"skill/.claude-plugin/plugin.json",
	]) {
		const manifest = z
			.object({ version: z.string() })
			.parse(JSON.parse(await readFile(join(packageRoot, manifestPath), "utf8")));

		if (manifest.version !== version) throw new Error("CLI and plugin versions must match before packing.");
	}

	const directory = join(packageRoot, "skill/runtime");
	const path = join(directory, "SHA256SUMS");

	const saved = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;

		return undefined;
	});

	let content = saved;

	if (content === undefined) {
		const response = await fetch(`${base}/releases/${version}/SHA256SUMS`, { signal: AbortSignal.timeout(30000) });

		if (!response.ok) throw new Error(`Publish compiled runtime ${version} before packing its plugin.`);
		content = await response.text();
	}

	validateManifest(content, version);

	if (saved === undefined) {
		await mkdir(directory, { recursive: true });
		const temporary = `${path}.${crypto.randomUUID()}.tmp`;
		await writeFile(temporary, content);
		await rename(temporary, path);
	}
}

export function validateManifest(content: string, version: string) {
	const entries = new Map<string, string>();

	for (const line of content.trim().split("\n")) {
		const match = /^([0-9a-f]{64})\s+([^/\s]+)$/.exec(line);

		if (!match?.[1] || !match[2] || entries.has(match[2]))
			throw new Error("Invalid or duplicate plugin runtime checksum.");
		entries.set(match[2], match[1]);
	}

	for (const target of PrivacyTarget.options) {
		const suffix = target.startsWith("windows-") ? "zip" : "tar.gz";

		if (!entries.has(`yello-v${version}-${target}.${suffix}`))
			throw new Error(`Missing pinned runtime for ${version} ${target}.`);
	}
}

if (import.meta.main) await preparePluginRuntime(resolve(import.meta.dir, ".."));
