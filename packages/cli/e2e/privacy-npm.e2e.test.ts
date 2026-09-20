import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { privacyTarget } from "@/lib/privacy/platform";
import { CLI_VERSION } from "@/lib/version";

const model = process.env.YELLO_PRIVACY_MODEL;

const enabled = process.env.YELLO_PRIVACY_NPM_E2E === "1";

describe.skipIf(!enabled || !model)("npm privacy runtime installation", () => {
	let root: string;
	const requests: string[] = [];
	let server: ReturnType<typeof Bun.serve>;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "privacy-npm-"));
		const extension = process.platform === "win32" ? "zip" : "tar.gz";
		const name = `yello-privacy-v${CLI_VERSION}-${privacyTarget()}.${extension}`;
		const archive = resolve(import.meta.dir, "../dist/release", name);
		const checksums = await readFile(`${archive}.sha256`, "utf8");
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
	});

	afterAll(async () => {
		server?.stop(true);

		if (root) await rm(root, { recursive: true, force: true });
	});

	async function run(args: string[], input = "") {
		const proc = Bun.spawn([process.execPath, resolve(import.meta.dir, "../dist/index.js"), "privacy", ...args], {
			env: {
				...process.env,
				YELLO_CONFIG_DIR: root,
				YELLO_DOWNLOAD_BASE_URL: `http://127.0.0.1:${server.port}/cli`,
			},
			stdin: new Response(input).body,
			stdout: "pipe",
			stderr: "pipe",
		});

		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);

		return { stdout, stderr, code };
	}

	test("downloads the exact release helper, verifies it, and reuses it offline", async () => {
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
	}, 180_000);
});
