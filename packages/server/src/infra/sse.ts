import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { logger, serializeError } from "./logger";

export type SSEFrame = { event: string; data: string };

/** Common connection lifetime, cancellation, heartbeat, and slow-reader policy for advisory streams. */
export function advisorySSE(
	c: Context,
	events: (signal: AbortSignal) => AsyncIterable<SSEFrame | null>,
	writeTimeoutMs?: number,
) {
	const headers = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" };

	// Hono dispatches HEAD through GET and discards the body without canceling it.
	if (c.req.method === "HEAD") return c.body(null, 200, headers);

	const response = streamSSE(c, async (stream) => {
		const lifetime = new AbortController();

		const abort = () => {
			lifetime.abort();
			stream.abort();
		};

		const expiry = setTimeout(abort, 60_000);
		const requestSignal = c.req.raw.signal;
		stream.onAbort(abort);
		requestSignal.addEventListener("abort", abort, { once: true });

		if (requestSignal.aborted) abort();

		try {
			if (lifetime.signal.aborted) return;

			for await (const event of events(lifetime.signal)) {
				if (lifetime.signal.aborted) break;
				const stalled = writeTimeoutMs ? setTimeout(abort, writeTimeoutMs) : undefined;

				try {
					if (event) await stream.writeSSE(event);
					else await stream.write(": heartbeat\n\n");
				} finally {
					clearTimeout(stalled);
				}
			}
		} catch (error) {
			if (!lifetime.signal.aborted) logger.warn("advisory stream failed", serializeError(error));
		} finally {
			lifetime.abort();
			clearTimeout(expiry);
			requestSignal.removeEventListener("abort", abort);
		}
	});

	for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);

	return response;
}
