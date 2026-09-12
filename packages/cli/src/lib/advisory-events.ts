import type { z } from "zod";
import { CliError } from "@/lib/json-output";

class EventFrames<T> {
	constructor(private readonly schema: z.ZodType<T>) {}
	private pending = "";
	private data = "";
	*push(text: string) {
		this.pending += text;
		let end: number;

		while ((end = this.pending.indexOf("\n")) >= 0) {
			const line = this.pending.slice(0, end).replace(/\r$/, "");
			this.pending = this.pending.slice(end + 1);

			if (!line && this.data) {
				yield this.schema.parse(JSON.parse(this.data));
				this.data = "";
			} else if (line.startsWith("data:")) this.data += line.slice(5).trimStart();

			if (this.data.length > 8192) throw oversized();
		}

		if (this.pending.length > 65536) throw oversized();
	}
}

function oversized() {
	return new CliError("Advisory event exceeds its limit.", "invalid_advisory_event");
}

export async function* advisoryEvents<T>(response: Response, signal: AbortSignal, schema: z.ZodType<T>) {
	if (!response.body) throw new CliError("Advisory stream has no body.", "stream_unavailable");
	const reader = response.body.getReader();

	const decoder = new TextDecoder(),
		frames = new EventFrames(schema);

	const cancel = () => {
		void reader.cancel().catch(() => {});
	};

	signal.addEventListener("abort", cancel, { once: true });

	try {
		while (!signal.aborted) {
			const { value, done } = await reader.read();

			if (done) break;
			yield* frames.push(decoder.decode(value, { stream: true }));
		}
	} finally {
		signal.removeEventListener("abort", cancel);
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
