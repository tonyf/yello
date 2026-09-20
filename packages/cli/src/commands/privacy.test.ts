import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRIVACY_MODELS } from "@/lib/privacy/manifest";

let root: string;

let runtime: string;

const directories: string[] = [];

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "privacy-cli-"));
	runtime = join(root, process.platform === "win32" ? "fake.exe" : "fake");

	const build = await Bun.build({
		entrypoints: [join(import.meta.dir, "../lib/privacy/fixtures/worker.ts")],
		compile: { outfile: runtime },
		format: "esm",
	});

	expect(build.success).toBe(true);
}, 30_000);

afterEach(async () => {
	for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

afterAll(async () => {
	await rm(root, { recursive: true, force: true });
});

async function config(ready = true) {
	const path = await mkdtemp(join(root, "config-"));
	directories.push(path);

	if (!ready) return path;
	await mkdir(join(path, "privacy"));
	const modelPath = join(path, "model");
	await writeFile(modelPath, "");
	await truncate(modelPath, PRIVACY_MODELS.f16.bytes);
	await writeFile(
		join(path, "privacy/settings.json"),
		JSON.stringify({
			version: 1,
			precision: "f16",
			modelPath,
			modelSha256: PRIVACY_MODELS.f16.sha256,
			modelBytes: PRIVACY_MODELS.f16.bytes,
			runtimePath: runtime,
		}),
	);

	return path;
}

async function run(
	path: string,
	input: string | Uint8Array<ArrayBuffer>,
	args: string[] = [],
	env: Record<string, string> = {},
) {
	const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../index.ts"), "privacy", ...args], {
		env: { ...process.env, YELLO_CONFIG_DIR: path, ...env },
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

test("local redact preserves exact whitespace and needs no login", async () => {
	const result = await run(await config(), "Élodie 😊 <secret>\r\n", ["redact"]);
	expect(result).toEqual({ stdout: "Élodie 😊 [redacted secret]\r\n", stderr: "", code: 0 });
});

test("JSONL returns one redacted record per input using one model instance", async () => {
	const result = await run(await config(), '{"text":"<secret>"}\n{"text":"<secret>\\n"}\n', ["redact", "--jsonl"]);
	expect(result.code).toBe(0);

	const records = result.stdout
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

	expect(records.map((record) => record.text)).toEqual(["[redacted secret]", "[redacted secret]\n"]);
	expect(records[1].redactions[0].score).toBe(0.5);
});

test("missing models, malformed input and bad flags never emit input or telemetry", async () => {
	let networkRequests = 0;

	const server = Bun.serve({
		port: 0,
		fetch() {
			networkRequests++;

			return new Response("{}");
		},
	});

	const env = { YELLO_SENTRY_DSN: `http://public@127.0.0.1:${server.port}/1` };

	try {
		const ready = await config();

		for (const [path, input, args] of [
			[await config(false), "secret-sentinel", ["redact"]],
			[ready, "secret-sentinel", ["redact", "--jsonl"]],
			[ready, new Uint8Array([0xc3]), ["redact"]],
			[ready, "secret-sentinel", ["redact", "--threshold", "2"]],
			[ready, "", ["setup", "--timeout", "0"]],
		] as const) {
			const result = await run(path, input, [...args], env);
			expect(result.code).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).not.toContain("secret-sentinel");
		}

		expect(networkRequests).toBe(0);
	} finally {
		server.stop(true);
	}
});

test("status is read-only and reports a removed model", async () => {
	const path = await config();
	const before = await readFile(join(path, "privacy/settings.json"), "utf8");
	await rm(join(path, "model"));
	const result = await run(path, "", ["status", "--no-pretty"]);
	expect(JSON.parse(result.stdout).data).toMatchObject({
		ready: false,
		modelAvailable: false,
		runtimeAvailable: true,
	});
	expect(await readFile(join(path, "privacy/settings.json"), "utf8")).toBe(before);
});

test("setup with a wrong local model preserves existing settings and performs no download", async () => {
	const path = await config();
	const before = await readFile(join(path, "privacy/settings.json"), "utf8");
	const invalid = join(path, "wrong-model");
	await writeFile(invalid, "not a model");

	const result = await run(path, "", [
		"setup",
		"--model",
		invalid,
		"--runtime",
		runtime,
		"--timeout",
		"300",
		"--no-pretty",
	]);

	expect(result.code).toBe(1);
	expect(JSON.parse(result.stderr).error.code).toBe("privacy_checksum_mismatch");
	expect(await readFile(join(path, "privacy/settings.json"), "utf8")).toBe(before);
});
