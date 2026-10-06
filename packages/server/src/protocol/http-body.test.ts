import { expect, test } from "vitest";
import { ApiBodyLimitError, readApiBody } from "./http-body";
import { API_BODY_LIMIT_BYTES } from "./limits";

test("body byte limits apply across chunks before decoding", async () => {
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(API_BODY_LIMIT_BYTES));
			controller.enqueue(new Uint8Array(1));
			controller.close();
		},
	});

	await expect(readApiBody(body)).rejects.toBeInstanceOf(ApiBodyLimitError);
});

test("cancellation releases a stalled body source without waiting for another chunk", async () => {
	const entered = Promise.withResolvers<void>();
	let canceled = false;

	const body = new ReadableStream<Uint8Array>({
		pull() {
			entered.resolve();
		},
		cancel() {
			canceled = true;
		},
	});

	const controller = new AbortController();
	const pending = readApiBody(body, controller.signal);
	await entered.promise;
	controller.abort(new Error("test-cancellation"));
	await expect(pending).rejects.toThrow("test-cancellation");
	expect(canceled).toBe(true);
	expect(body.locked).toBe(false);
});
