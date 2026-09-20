import { expect, test } from "vitest";
import { DirectionalStreamError, directionalEvents } from "./directional";

test("errored stream cancellation preserves the read failure and releases its lock", async () => {
	const failure = new Error("Deadline exceeded");
	const abort = new AbortController();
	let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;

	const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
		start(value) {
			controller = value;
		},
	});

	const next = directionalEvents({ body }, abort.signal).next();
	controller.error(failure);
	abort.abort();
	await expect(next).rejects.toBe(failure);
	expect(body.locked).toBe(false);
});

test("cleanup rejection does not replace the protocol error", async () => {
	const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('event: error\ndata: {"error":"history_gap"}\n\n'));
		},
		cancel() {
			return Promise.reject(new Error("already disconnected"));
		},
	});

	await expect(directionalEvents({ body }, new AbortController().signal).next()).rejects.toMatchObject({
		code: "history_gap",
	});
	expect(body.locked).toBe(false);
});

for (const code of ["stream_failed", "history_gap"]) {
	test(`SSE preserves ${code} across every CRLF split`, async () => {
		const frame = `event: error\r\ndata: ${JSON.stringify({ error: code })}\r\n\r\n`;

		for (let split = 1; split < frame.length; split++) {
			const response = new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode(frame.slice(0, split)));
						controller.enqueue(new TextEncoder().encode(frame.slice(split)));
						controller.close();
					},
				}),
			);

			await expect(directionalEvents(response, new AbortController().signal).next()).rejects.toMatchObject({
				code,
				retryable: code === "stream_failed",
			});
		}

		expect(new DirectionalStreamError(code)).toBeInstanceOf(Error);
	});
}
