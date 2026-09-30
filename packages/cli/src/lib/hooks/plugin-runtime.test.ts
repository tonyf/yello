import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { privacyTarget } from "@/lib/privacy/platform";
import { CLI_VERSION } from "@/lib/version";

async function fixture(
	corrupt = false,
	releaseArchive?: string,
	staleLock: "none" | "dead" | "empty" | "reused" | "legacy-reused" | "live" = "none",
) {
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

	let liveOwner: string | undefined;

	if (staleLock !== "none") {
		const lock = join(root, "cache", `${version}-${privacyTarget()}-${digest}.lock`);
		mkdirSync(lock, { recursive: true });

		if (staleLock === "dead") writeFileSync(join(lock, "owner.999999999.stale"), "");

		if (["reused", "legacy-reused", "live"].includes(staleLock)) {
			const owner = join(lock, `owner.${process.pid}.stale`);

			const started = Bun.spawnSync(["ps", "-p", String(process.pid), "-o", "lstart="], {
				env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
			});

			expect(started.exitCode).toBe(0);
			const epoch = Date.parse(`${started.stdout.toString().trim()} UTC`) / 1000;

			expect(Number.isFinite(epoch)).toBe(true);
			writeFileSync(owner, staleLock === "legacy-reused" ? "" : `v1:${staleLock === "live" ? epoch : 1}\n`);

			if (staleLock === "legacy-reused") utimesSync(owner, 1, 1);

			if (staleLock === "live") liveOwner = owner;
		}
	}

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

	const launch = async (fastWait = false) => {
		const bin = join(root, "fast-wait");

		if (fastWait) {
			mkdirSync(bin, { recursive: true });
			writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexec /bin/sleep 0.001\n", { mode: 0o755 });
		}

		const process = Bun.spawn(["/bin/sh", join(plugin, "scripts/yello"), "mcp", "argument with spaces"], {
			env: { ...environment, ...(fastWait && { PATH: `${bin}:${environment.PATH}` }) },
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
		releaseOwner() {
			if (liveOwner) unlinkSync(liveOwner);
		},
		async useWget(stall = true) {
			const bin = join(root, "bin");
			mkdirSync(bin);
			writeFileSync(
				join(bin, "wget"),
				'#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/wget-args"\n' +
					(stall
						? "while :; do /bin/sleep 1; done\n"
						: 'while [ "$#" -gt 0 ]; do if [ "$1" = -O ]; then shift; archive="$1"; fi; url="$1"; shift; done\nexec "$TEST_CURL" -fsS "$url" -o "$archive"\n'),
				{ mode: 0o755 },
			);

			if (stall)
				writeFileSync(
					join(bin, "sleep"),
					'#!/bin/sh\nif [ "$1" = 110 ]; then /bin/sleep 0.1; else /bin/sleep "$@"; fi\n',
					{ mode: 0o755 },
				);

			// Exercise the wget-only path on hosts that also have system curl. The
			// download remains stalled while only the watchdog's clock is accelerated.
			const process = Bun.spawn(
				[
					"/bin/sh",
					"-c",
					'command() { if [ "$2" = curl ]; then return 1; fi; type "$2" >/dev/null 2>&1; }; runtime_path=$(. "$1"); result=$?; [ "$result" -eq 0 ] || exit "$result"; "$runtime_path" mcp',
					join(plugin, "scripts/runtime"),
					join(plugin, "scripts/runtime"),
				],
				{
					env: {
						...environment,
						PATH: `${bin}:${environment.PATH}`,
						TEST_CURL: Bun.which("curl") ?? "/usr/bin/curl",
					},
					stdout: "pipe",
					stderr: "pipe",
				},
			);

			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(process.stdout).text(),
				new Response(process.stderr).text(),
				process.exited,
			]);

			return { stdout, stderr, exitCode, args: readFileSync(join(root, "wget-args"), "utf8") };
		},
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

test.each(["none", "dead", "empty"] as const)(
	"concurrent plugin starts install once and reuse it offline (stale lock: %s)",
	async (staleLock) => {
		const f = await fixture(false, undefined, staleLock);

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
	},
	15000,
);

test.each(["reused", "legacy-reused"] as const)(
	"a live reused PID does not strand the %s installer lock",
	async (lock) => {
		const f = await fixture(false, undefined, lock);

		try {
			const result = await f.launch(true);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stdout).toBe("mcp\nargument with spaces\n");
			expect(f.downloads()).toBe(1);
		} finally {
			f.close();
		}
	},
);

test("a live installer with the same start identity retains its lock", async () => {
	const f = await fixture(false, undefined, "live");

	try {
		const waiting = f.launch();
		await Bun.sleep(200);
		expect(f.downloads()).toBe(0);
		f.releaseOwner();
		const result = await waiting;
		expect(result.exitCode, result.stderr).toBe(0);
		expect(f.downloads()).toBe(1);
	} finally {
		f.close();
	}
});

test("wget has one attempt and a total deadline that releases the install lock", async () => {
	const f = await fixture();

	try {
		const result = await f.useWget();
		expect(result.exitCode).not.toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("110-second deadline");
		expect(result.args).toContain("-t\n1\n");
		expect((await f.launch()).exitCode).toBe(0);
	} finally {
		f.close();
	}
});

test("a successful wget download returns before its watchdog deadline", async () => {
	const f = await fixture();

	try {
		const result = await f.useWget(false);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toBe("mcp\n");
	} finally {
		f.close();
	}
}, 5000);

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
