import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { privacyTarget } from "@/lib/privacy/platform";
import { CLI_VERSION } from "@/lib/version";

async function fixture(corrupt = false, releaseArchive?: string) {
	const root = mkdtempSync(join(tmpdir(), "yello plugin runtime "));
	const plugin = join(root, "plugin");
	const stage = join(root, "stage");
	const archive = join(root, "runtime.tar.gz");
	const version = releaseArchive ? CLI_VERSION : "1.2.3";
	const artifact = `yello-v${version}-${privacyTarget()}.tar.gz`;

	for (const directory of [stage, join(plugin, ".codex-plugin"), join(plugin, "runtime")])
		mkdirSync(directory, { recursive: true });
	cpSync(resolve(import.meta.dir, "../../../skill/scripts"), join(plugin, "scripts"), { recursive: true });
	writeFileSync(join(plugin, ".codex-plugin/plugin.json"), `{\n"version": "${version}"\n}\n`);
	writeFileSync(
		join(stage, "yello"),
		`#!/bin/sh\nif [ "$1" = --version ]; then echo 'yello ${version}'; else printf '%s\\n' "$@"; fi\n`,
		{ mode: 0o755 },
	);
	expect(Bun.spawnSync(["tar", "-czf", archive, "-C", stage, "yello"]).exitCode).toBe(0);

	if (releaseArchive) cpSync(releaseArchive, archive);
	const digest = new Bun.CryptoHasher("sha256").update(await Bun.file(archive).arrayBuffer()).digest("hex");
	writeFileSync(join(plugin, "runtime/SHA256SUMS"), `${digest}  ${artifact}\n`);
	let downloads = 0;

	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			if (new URL(request.url).pathname !== `/releases/${version}/${artifact}`)
				return new Response(null, { status: 404 });
			downloads++;

			return new Response(corrupt ? "corrupt bytes" : Bun.file(archive));
		},
	});

	const environment = {
		HOME: root,
		PATH: "/usr/bin:/bin",
		YELLO_PLUGIN_CACHE: join(root, "cache"),
		YELLO_DOWNLOAD_BASE_URL: `http://127.0.0.1:${server.port}`,
	};

	const launch = async () => {
		const process = Bun.spawn(["/bin/sh", join(plugin, "scripts/yello"), "mcp", "argument with spaces"], {
			env: environment,
			stdout: "pipe",
			stderr: "pipe",
		});

		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(process.stdout).text(),
			new Response(process.stderr).text(),
			process.exited,
		]);

		return { stdout, stderr, exitCode };
	};

	return {
		launch,
		transport: () =>
			new StdioClientTransport({
				command: "/bin/sh",
				args: [join(plugin, "scripts/yello"), "mcp", "--via", "codex"],
				env: environment,
				stderr: "pipe",
			}),
		downloads: () => downloads,
		offline() {
			server.stop(true);
		},
		close() {
			server.stop(true);
			rmSync(root, { recursive: true, force: true });
		},
	};
}

test("concurrent plugin starts install one verified runtime and then reuse it offline", async () => {
	const f = await fixture();

	try {
		const results = await Promise.all([f.launch(), f.launch(), f.launch()]);

		for (const result of results) {
			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stdout).toBe("mcp\nargument with spaces\n");
		}

		expect(f.downloads()).toBe(1);
		f.offline();
		expect((await f.launch()).exitCode).toBe(0);
		expect(f.downloads()).toBe(1);
	} finally {
		f.close();
	}
});

test("a checksum mismatch never executes or caches the downloaded runtime", async () => {
	const f = await fixture(true);

	try {
		for (let attempt = 0; attempt < 2; attempt++) {
			const result = await f.launch();
			expect(result.exitCode).not.toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain("checksum verification failed");
		}

		expect(f.downloads()).toBe(2);
	} finally {
		f.close();
	}
});

const compiledArchive = process.env.YELLO_RUNTIME_ARCHIVE;

test.skipIf(!compiledArchive)(
	"released archive bootstraps and serves MCP without a global CLI",
	async () => {
		const f = await fixture(false, compiledArchive);
		const client = new Client({ name: "packaged-runtime-test", version: "1" });

		try {
			await client.connect(f.transport());
			expect((await client.listTools()).tools).toHaveLength(17);
			const result = await client.callTool({ name: "get_context", arguments: {} });
			expect(result.structuredContent).toMatchObject({ ok: false, error: { code: "mcp_context_required" } });
			expect(f.downloads()).toBe(1);
		} finally {
			await client.close();
			f.close();
		}
	},
	60000,
);
