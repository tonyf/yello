import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeReady } from "./assets";
import { LocalPiiDetector } from "./detect";
import { PrivacyWorker } from "./worker";

let root: string;

let runtime: string;

const workers: PrivacyWorker[] = [];

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "privacy-worker-"));
	runtime = join(root, process.platform === "win32" ? "fake.exe" : "fake");

	const build = await Bun.build({
		entrypoints: [join(import.meta.dir, "fixtures", "worker.ts")],
		compile: { outfile: runtime },
		format: "esm",
	});

	expect(build.success).toBe(true);
}, 30_000);

afterEach(async () => {
	for (const worker of workers.splice(0)) await worker.close();
});

afterAll(async () => {
	await rm(root, { recursive: true, force: true });
});

function start(mode = "normal", timeout = 1000) {
	const worker = new PrivacyWorker(runtime, mode, 0.5, 1, timeout);
	workers.push(worker);

	return worker;
}

test("checks the helper version and reuses one process with exact UTF-8 framing", async () => {
	expect(await runtimeReady(runtime)).toBe(true);
	const worker = start();
	await worker.ready();
	const first = await worker.classify('😊 <secret>\n"\0');
	expect(first.spans).toEqual([{ start: 5, end: 13, label: "secret", score: 1 }]);
	expect((await worker.classify("<secret>")).spans[0]?.score).toBe(0.5);
	expect((await worker.classify("")).spans).toEqual([]);
});

test.each(["invalid-json", "truncated"])("%s response fails without reflecting raw output", async (mode) => {
	const worker = start(mode);
	await worker.ready();
	let error: unknown;

	try {
		await worker.classify("<secret>");
	} catch (cause) {
		error = cause;
	}

	expect(error).toBeInstanceOf(Error);
	expect(String(error)).not.toContain("secret-sentinel");
});

test.each(["slow-response", "blocked-input"])("%s is bounded including writes blocked on stdin", async (mode) => {
	const worker = start(mode, 200);
	await worker.ready();
	await expect(worker.classify("x".repeat(1024 * 1024))).rejects.toThrow("timed out");
});

test("model load timeout and native crashes fail closed", async () => {
	await expect(start("slow-ready", 100).ready()).rejects.toThrow("timed out");
	await expect(start("crash").ready()).rejects.toThrow("stopped");
});

test("cancellation kills inference and the closed worker cannot be reused", async () => {
	const worker = start("slow-response", 5000);
	await worker.ready();
	const cancel = new AbortController();
	const inference = worker.classify("<secret>", cancel.signal);
	cancel.abort();
	await expect(inference).rejects.toMatchObject({ code: "privacy_canceled" });
	await worker.close();
	await expect(worker.classify("safe")).rejects.toMatchObject({ code: "privacy_worker_unavailable" });
});

test("the shared detector serializes requests, reuses the model, and unloads it when idle", async () => {
	let starts = 0;

	const detector = new LocalPiiDetector(async (signal) => {
		starts++;
		const worker = start();
		await worker.ready(signal);

		return worker;
	}, 10);

	try {
		const results = await Promise.all([detector.detect("😊 <secret>"), detector.detect("a@example.com")]);
		expect(results[0].spans).toContainEqual({ category: "secret", start: 5, end: 13 });
		expect(results[1].spans).toContainEqual({ category: "email", start: 0, end: 13 });
		expect(starts).toBe(1);
		await Bun.sleep(30);
		await detector.detect("safe");
		expect(starts).toBe(2);
	} finally {
		await detector.close();
	}
});

test("the child does not inherit credentials or GGML debug controls", async () => {
	const credential = process.env.TEST_PRIVATE_CREDENTIAL;
	const debug = process.env.PF_DUMP_TAPS;
	process.env.TEST_PRIVATE_CREDENTIAL = "secret";
	process.env.PF_DUMP_TAPS = "/tmp/must-not-be-written";

	try {
		const worker = start();
		await worker.ready();
		expect((await worker.classify("safe")).spans).toEqual([]);
	} finally {
		if (credential === undefined) delete process.env.TEST_PRIVATE_CREDENTIAL;
		else process.env.TEST_PRIVATE_CREDENTIAL = credential;

		if (debug === undefined) delete process.env.PF_DUMP_TAPS;
		else process.env.PF_DUMP_TAPS = debug;
	}
});
