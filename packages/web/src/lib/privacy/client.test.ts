import { createPiiReport } from "@yellobook/privacy/detect";
import { afterEach, expect, test, vi } from "vitest";
import { BrowserPiiDetector } from "./client";

function fixture() {
	const messages: { id: string; content: string }[] = [];
	const terminate = vi.fn();

	const worker = {
		postMessage: (message: { id: string; content: string }) => messages.push(message),
		terminate,
		onmessage: null,
		onerror: null,
	};

	// SAFETY: This fixture implements the Worker methods and handlers used by BrowserPiiDetector.
	const fake = worker as unknown as Worker;
	const detector = new BrowserPiiDetector(() => fake);
	const reply = async (data: unknown) => fake.onmessage?.(new MessageEvent("message", { data }));

	return { detector, messages, terminate, reply };
}

afterEach(() => vi.useRealTimers());

test("returns only content-bound reports and releases model memory after idle", async () => {
	vi.useFakeTimers();
	const f = fixture();
	const content = "😊 a@example.com";
	const pending = f.detector.detect(content);
	const { id } = f.messages[0];
	await f.reply({ type: "progress", id, progress: { stage: "checking" } });
	expect(f.detector.getSnapshot()).toMatchObject({ active: true, stage: "checking" });
	const report = await createPiiReport(content, []);
	await f.reply({ type: "result", id, report });
	expect(await pending).toEqual(report);
	expect(f.detector.getSnapshot()).toEqual({ active: false });
	await vi.advanceTimersByTimeAsync(120_000);
	expect(f.terminate).toHaveBeenCalledTimes(1);
});

test("cancel terminates loading and ignores late results", async () => {
	const f = fixture();
	const pending = f.detector.detect("private candidate");
	const rejected = expect(pending).rejects.toThrow("canceled");
	f.detector.cancel();
	await rejected;
	await f.reply({ type: "result", id: f.messages[0].id, report: await createPiiReport("private candidate", []) });
	expect(f.detector.getSnapshot()).toEqual({ active: false });
	expect(f.terminate).toHaveBeenCalledTimes(1);
});

test("rejects stale-content results without treating them as a safe empty report", async () => {
	const f = fixture();
	const pending = f.detector.detect("new content");
	const rejected = expect(pending).rejects.toThrow("did not match");
	await f.reply({ type: "result", id: f.messages[0].id, report: await createPiiReport("old content", []) });
	await rejected;
	expect(f.terminate).toHaveBeenCalledTimes(1);
});

test("bounds inference independently of model download time", async () => {
	vi.useFakeTimers();
	const f = fixture();
	const pending = f.detector.detect("candidate");
	const rejected = expect(pending).rejects.toThrow("timed out");
	await vi.advanceTimersByTimeAsync(120_000);
	await f.reply({ type: "progress", id: f.messages[0].id, progress: { stage: "checking" } });
	await vi.advanceTimersByTimeAsync(30_000);
	await rejected;
	expect(f.terminate).toHaveBeenCalledTimes(1);
});

test("a session abort stops the worker and cannot complete a pending report", async () => {
	const f = fixture();
	const controller = new AbortController();
	const pending = f.detector.detect("private draft", controller.signal);
	const rejected = expect(pending).rejects.toThrow("session changed");
	controller.abort();
	await rejected;
	expect(f.terminate).toHaveBeenCalledTimes(1);
	expect(f.detector.getSnapshot()).toEqual({ active: false });
});

test("a slow progressing download outlives ten minutes but stalls still fail", async () => {
	vi.useFakeTimers();
	const f = fixture();
	const pending = f.detector.detect("candidate");
	const rejected = expect(pending).rejects.toThrow("download stalled");
	const { id } = f.messages[0];

	for (let minute = 0; minute < 15; minute++) {
		await f.reply({
			type: "progress",
			id,
			progress: { stage: "downloading", percent: minute, downloadedBytes: minute + 1 },
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(f.terminate).not.toHaveBeenCalled();
	}

	// Repeated callbacks with unchanged bytes do not disguise a stalled transfer.
	await f.reply({ type: "progress", id, progress: { stage: "downloading", percent: 14, downloadedBytes: 15 } });
	await vi.advanceTimersByTimeAsync(60_000);
	await rejected;
	expect(f.terminate).toHaveBeenCalledTimes(1);
});
