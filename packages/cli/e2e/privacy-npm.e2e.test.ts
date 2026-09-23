import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { privacyTarget } from "@/lib/privacy/platform";
import { CLI_VERSION } from "@/lib/version";

const model = process.env.YELLO_PRIVACY_MODEL;

const enabled = process.env.YELLO_PRIVACY_NPM_E2E === "1";

const commandTimeoutMs = 180_000;

describe.skipIf(!enabled || !model)("npm privacy runtime installation", () => {
	let root: string;
	let standalone: string;
	const requests: string[] = [];
	let server: ReturnType<typeof Bun.serve>;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "privacy-npm-模型-"));
		const extension = process.platform === "win32" ? "zip" : "tar.gz";
		const name = `yello-privacy-v${CLI_VERSION}-${privacyTarget()}.${extension}`;
		const archive = resolve(import.meta.dir, "../dist/release", name);
		const checksums = await readFile(`${archive}.sha256`, "utf8");
		const cliArchive = resolve(import.meta.dir, "../dist/release", name.replace("yello-privacy-v", "yello-v"));
		const extract = join(root, "standalone");
		await mkdir(extract);

		const command =
			process.platform === "win32"
				? [
						"powershell.exe",
						"-NoProfile",
						"-Command",
						"Expand-Archive -LiteralPath $env:PRIVACY_TEST_ARCHIVE -DestinationPath $env:PRIVACY_TEST_EXTRACT",
					]
				: ["tar", "-xzf", cliArchive, "-C", extract];

		const unpack = Bun.spawn(command, {
			env: { ...process.env, PRIVACY_TEST_ARCHIVE: cliArchive, PRIVACY_TEST_EXTRACT: extract },
			stdout: "ignore",
			stderr: "inherit",
		});

		expect(await unpack.exited).toBe(0);
		standalone = join(extract, process.platform === "win32" ? "yello.exe" : "yello");
		server = Bun.serve({
			port: 0,
			async fetch(request) {
				const path = new URL(request.url).pathname;
				requests.push(path);

				if (basename(path) === "SHA256SUMS") return new Response(checksums);

				if (basename(path) === name) return new Response(Bun.file(archive));

				return new Response("not found", { status: 404 });
			},
		});
	}, 60_000);

	afterAll(async () => {
		server?.stop(true);

		if (root) await rm(root, { recursive: true, force: true });
	}, 30_000);

	async function run(args: string[], input = "", cli?: string) {
		const entry = cli ? [cli] : [process.execPath, resolve(import.meta.dir, "../dist/index.js")];
		const label = `${cli ? "standalone" : "npm"} privacy ${args[0]}`;
		const started = performance.now();
		console.info(`${label}: starting`);

		const proc = Bun.spawn([...entry, "privacy", ...args], {
			env: {
				...process.env,
				YELLO_CONFIG_DIR: root,
				YELLO_DOWNLOAD_BASE_URL: `http://127.0.0.1:${server.port}/cli`,
			},
			stdin: new Response(input).body,
			stdout: "pipe",
			stderr: "pipe",
			timeout: commandTimeoutMs,
			killSignal: "SIGKILL",
		});

		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);

		console.info(`${label}: exit ${code} after ${((performance.now() - started) / 1000).toFixed(1)}s`);

		return { stdout, stderr, code };
	}

	test(
		"downloads the exact release helper, verifies it, and reuses it offline",
		async () => {
			const setup = await run(["setup", "--model", model!, "--no-pretty"]);
			expect(setup.code, setup.stderr).toBe(0);
			expect(requests).toHaveLength(2);
			expect(requests[0]).toBe(`/cli/releases/${CLI_VERSION}/SHA256SUMS`);
			server.stop(true);
			const result = await run(["redact"], "Contact John Doe at jdoe@example.com.\n");
			expect(result).toEqual({ code: 0, stderr: "", stdout: "Contact [redacted person] at [redacted email].\n" });
			const repeat = await run(["setup", "--model", model!, "--no-pretty"]);
			expect(repeat.code, repeat.stderr).toBe(0);
			expect(requests).toHaveLength(2);
			// A damaged bundled helper must not shadow a healthy, verified cache.
			await writeFile(
				join(root, "standalone/privacy", process.platform === "win32" ? "yello-privacy.exe" : "yello-privacy"),
				"corrupt binary",
			);
			const repaired = await run(["redact"], "Contact John Doe at jdoe@example.com.\n", standalone);
			expect(repaired).toEqual({ code: 0, stderr: "", stdout: "Contact [redacted person] at [redacted email].\n" });
		},
		// Four fresh model loads and two full checksums must not share one command's deadline.
		4 * commandTimeoutMs + 10_000,
	);
});
