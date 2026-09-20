import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const model = process.env.YELLO_PRIVACY_MODEL;

const native = process.env.YELLO_PRIVACY_RUNTIME;

const cliPath = process.env.YELLO_PRIVACY_CLI;

describe.skipIf(!model)("real local privacy inference", () => {
	let config: string;
	const entry = cliPath ? [cliPath] : [process.execPath, resolve(import.meta.dir, "../src/index.ts")];

	async function run(args: string[], input = "") {
		const proc = Bun.spawn([...entry, "privacy", ...args], {
			env: { ...process.env, YELLO_CONFIG_DIR: config },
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

	beforeAll(async () => {
		config = await mkdtemp(join(tmpdir(), "privacy-real-"));

		const args = [
			"setup",
			"--model",
			model!,
			"--precision",
			process.env.YELLO_PRIVACY_PRECISION ?? "f16",
			"--no-pretty",
		];

		if (native) args.push("--runtime", native);
		const result = await run(args);
		expect(result.code, result.stderr + result.stdout).toBe(0);
	}, 180_000);

	afterAll(async () => {
		if (config) await rm(config, { recursive: true, force: true });
	});

	test("classifies Unicode, secrets and repeated requests through the shipped command", async () => {
		const samples = [
			"Contact John Doe at jdoe@example.com.",
			"Élodie 😊 Contact: Alice Smith. Email alice@example.com\n",
			"My password is notARealSecret123 and my phone is 415-555-0123.",
			"Keep this newline.\n",
			"",
		];

		const result = await run(["redact", "--jsonl"], samples.map((text) => JSON.stringify({ text })).join("\n"));
		expect(result.code, result.stderr).toBe(0);

		const records = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));

		expect(records.map((record) => record.text)).toEqual([
			"Contact [redacted person] at [redacted email].",
			"[redacted person] 😊 Contact: [redacted person]. Email [redacted email]\n",
			"My password is [redacted secret] and my phone is [redacted phone].",
			"Keep this newline.\n",
			"",
		]);
	}, 120_000);

	test("default text output preserves newline and --categories is respected", async () => {
		const result = await run(["redact", "--categories", "email"], "Contact John Doe at jdoe@example.com.\n");
		expect(result).toEqual({ code: 0, stderr: "", stdout: "Contact John Doe at [redacted email].\n" });
	}, 120_000);
});
