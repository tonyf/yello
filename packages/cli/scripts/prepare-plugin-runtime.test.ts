import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrivacyTarget } from "../src/lib/privacy/platform";
import { preparePluginRuntime } from "./prepare-plugin-runtime";

async function versions(root: string) {
	await writeFile(join(root, "package.json"), JSON.stringify({ version: "1.2.3" }));

	for (const host of [".codex-plugin", ".claude-plugin"]) {
		await mkdir(join(root, "skill", host), { recursive: true });
		await writeFile(join(root, "skill", host, "plugin.json"), JSON.stringify({ version: "1.2.3" }));
	}

	await mkdir(join(root, "plugin"));
	await writeFile(join(root, "plugin/plugin.json"), JSON.stringify({ version: "1.2.3" }));
}

test("npm packing pins the complete matching release and reuses its manifest offline", async () => {
	const root = await mkdtemp(join(tmpdir(), "yello-npm-plugin-"));
	await versions(root);
	let requests = 0;

	const checksums = PrivacyTarget.options
		.map((target) => `${"a".repeat(64)}  yello-v1.2.3-${target}.${target.startsWith("windows-") ? "zip" : "tar.gz"}`)
		.join("\n");

	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			expect(new URL(request.url).pathname).toBe("/releases/1.2.3/SHA256SUMS");
			requests++;

			return new Response(checksums);
		},
	});

	try {
		await preparePluginRuntime(root, `http://127.0.0.1:${server.port}`);
		expect(await readFile(join(root, "skill/runtime/SHA256SUMS"), "utf8")).toBe(checksums);
		server.stop(true);
		await preparePluginRuntime(root);
		expect(requests).toBe(1);
	} finally {
		server.stop(true);
		await rm(root, { recursive: true, force: true });
	}
});

test.each(["wrong-version", "incomplete", "duplicate", "mismatched-plugin", "mismatched-portable"])(
	"npm packing rejects a %s runtime manifest",
	async (kind) => {
		const root = await mkdtemp(join(tmpdir(), "yello-npm-plugin-"));

		try {
			await versions(root);

			if (kind === "mismatched-plugin")
				await writeFile(join(root, "skill/.codex-plugin/plugin.json"), JSON.stringify({ version: "1.2.2" }));

			if (kind === "mismatched-portable")
				await writeFile(join(root, "plugin/plugin.json"), JSON.stringify({ version: "1.2.2" }));
			await mkdir(join(root, "skill/runtime"), { recursive: true });
			const entry = `${"a".repeat(64)}  yello-v${kind === "wrong-version" ? "1.2.2" : "1.2.3"}-darwin-arm64.tar.gz\n`;
			await writeFile(join(root, "skill/runtime/SHA256SUMS"), kind === "duplicate" ? entry + entry : entry);
			await expect(preparePluginRuntime(root)).rejects.toThrow();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
