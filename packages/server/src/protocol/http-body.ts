import { API_BODY_LIMIT_BYTES } from "./limits";

export { MCP_RESPONSE_BODY_LIMIT_BYTES } from "./limits";

export class ApiBodyLimitError extends Error {
	constructor() {
		super("API body limit exceeded");
	}
}

/** Bound encoded bytes before parsing, including cancellation of a stalled source. */
export async function readApiBody(
	body: ReadableStream<Uint8Array> | null,
	signal?: AbortSignal,
	limitBytes = API_BODY_LIMIT_BYTES,
) {
	if (!body) return undefined;
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;

	const cancel = () => {
		void reader.cancel().catch(() => {});
	};

	signal?.addEventListener("abort", cancel, { once: true });

	try {
		while (true) {
			signal?.throwIfAborted();
			const next = await reader.read();
			signal?.throwIfAborted();

			if (next.done) break;
			bytes += next.value.length;

			if (bytes > limitBytes) {
				await reader.cancel();
				throw new ApiBodyLimitError();
			}

			chunks.push(next.value);
		}

		const body = new Uint8Array(bytes);
		let offset = 0;

		for (const chunk of chunks) {
			body.set(chunk, offset);
			offset += chunk.length;
		}

		return body;
	} finally {
		signal?.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}
