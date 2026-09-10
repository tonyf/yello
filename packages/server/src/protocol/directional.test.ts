import { expect, test } from "vitest";
import { DirectionalStreamError, directionalEvents } from "./directional";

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
