import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFile, link, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readPiiReport } from "@yellobook/privacy";
import { LocalPiiDetector } from "../src/lib/privacy/detect";
import { PrivacyWorker } from "../src/lib/privacy/worker";

const model = process.env.YELLO_PRIVACY_MODEL;

const native = process.env.YELLO_PRIVACY_RUNTIME;

const cliPath = process.env.YELLO_PRIVACY_CLI;

describe.skipIf(!model)("real local privacy inference", () => {
	let config: string;
	let runtime: string;
	let localModel: string;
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
		config = await mkdtemp(join(tmpdir(), "privacy-real-模型-"));
		localModel = join(config, "modèle-模型-🔒.gguf");
		await link(model!, localModel).catch(async (error: NodeJS.ErrnoException) => {
			if (error.code !== "EXDEV") throw error;
			await copyFile(model!, localModel);
		});

		const args = [
			"setup",
			"--model",
			localModel,
			"--precision",
			process.env.YELLO_PRIVACY_PRECISION ?? "f16",
			"--no-pretty",
		];

		if (native) args.push("--runtime", native);
		const result = await run(args);
		expect(result.code, result.stderr + result.stdout).toBe(0);
		runtime = JSON.parse(result.stdout).data.runtimePath;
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

	test("automatic detection combines real model spans with local format checks", async () => {
		let starts = 0;

		const detector = new LocalPiiDetector(async (signal) => {
			starts++;
			const worker = new PrivacyWorker(runtime, localModel, 0.5, 1, 25_000);
			await worker.ready(signal);

			return worker;
		});

		try {
			const text = "Contact John Doe at jdoe@example.com.";
			const report = await detector.detect(text);
			expect(await readPiiReport(text, report)).toEqual([
				{ category: "person", start: 8, end: 16, value: "John Doe" },
				{ category: "email", start: 20, end: 36, value: "jdoe@example.com" },
			]);
			const card = "Card 4242 4242 4242 4242";
			expect((await readPiiReport(card, await detector.detect(card))).map((span) => span.category)).toContain(
				"credit_card",
			);
			const token = "My email is [[pii:9ae4f378-3fb3-414a-86b5-612345670001]].";
			expect((await detector.detect(token)).spans).toEqual([]);
			expect(starts).toBe(1);
		} finally {
			await detector.close();
		}
	}, 60_000);

	test("native inference stops when its owner is forcibly terminated", async () => {
		const owner = Bun.spawn(
			[
				process.execPath,
				"-e",
				`
				const helper = Bun.spawn([process.env.PRIVACY_TEST_RUNTIME, process.env.PRIVACY_TEST_MODEL, "0.5", "1", String(process.pid)], {
					stdin: "pipe", stdout: "pipe", stderr: "ignore",
				});
				const reader = helper.stdout.getReader();
				let ready = "";
				while (!ready.includes("\\n")) {
					const next = await reader.read();
					if (next.done) process.exit(1);
					ready += new TextDecoder().decode(next.value);
				}
				if (!JSON.parse(ready).ready) process.exit(1);
				const text = Buffer.from("Contact John Doe at jdoe@example.com. ".repeat(2000));
				const header = Buffer.alloc(4);
				header.writeUInt32LE(text.length);
				helper.stdin.write(header);
				helper.stdin.write(text);
				await helper.stdin.flush();
				await Bun.sleep(300);
				if (helper.exitCode !== null) process.exit(1);
				console.log(helper.pid);
				await helper.exited;
				`,
			],
			{
				env: { ...process.env, PRIVACY_TEST_RUNTIME: runtime, PRIVACY_TEST_MODEL: localModel },
				stdout: "pipe",
				stderr: "pipe",
			},
		);

		let helperPid: number | undefined;

		function helperAlive() {
			try {
				process.kill(helperPid!, 0);
			} catch {
				return false;
			}

			if (process.platform === "win32") return true;

			const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(helperPid)])
				.stdout.toString()
				.trim();

			return state !== "" && !state.startsWith("Z");
		}

		try {
			const reader = owner.stdout.getReader();
			const message = await reader.read();
			helperPid = Number(new TextDecoder().decode(message.value).trim());
			expect(helperPid).toBeGreaterThan(0);
			expect(helperAlive()).toBe(true);
			owner.kill("SIGKILL");
			await owner.exited;
			const deadline = Date.now() + 5_000;

			while (helperAlive() && Date.now() < deadline) await Bun.sleep(50);
			expect(helperAlive()).toBe(false);
		} finally {
			owner.kill();
			await owner.exited;

			if (helperPid && helperAlive()) process.kill(helperPid, "SIGKILL");
		}
	}, 120_000);
});
