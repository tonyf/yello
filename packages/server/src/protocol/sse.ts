/** Split a server-sent event body into raw frames, bounding the unparsed buffer. */
export async function* sseFrames(response: Pick<Response, "body">, signal: AbortSignal): AsyncGenerator<string> {
	if (!response.body) throw new Error("missing_stream_body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	const abort = () => {
		void reader.cancel();
	};

	signal.addEventListener("abort", abort, { once: true });

	try {
		while (!signal.aborted) {
			const { value, done } = await reader.read();

			if (done) break;
			buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll("\r\n", "\n");

			if (buffer.length > 2_097_152) throw new Error("stream_frame_too_large");
			let end = buffer.indexOf("\n\n");

			while (end >= 0) {
				yield buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				end = buffer.indexOf("\n\n");
			}
		}
	} finally {
		signal.removeEventListener("abort", abort);
		await reader.cancel();
		reader.releaseLock();
	}
}
