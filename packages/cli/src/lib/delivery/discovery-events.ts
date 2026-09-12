import { DiscoveryEvent } from "@yellobook/server/chat-discovery";
import { CliError } from "@/lib/json-output";

class EventFrames {
	private pending = "";
	private data = "";
	*push(text: string) {
		this.pending += text;
		let end: number;

		while ((end = this.pending.indexOf("\n")) >= 0) {
			const line = this.pending.slice(0, end).replace(/\r$/, "");
			this.pending = this.pending.slice(end + 1);

			if (!line && this.data) {
				yield DiscoveryEvent.parse(JSON.parse(this.data));
				this.data = "";
			} else if (line.startsWith("data:")) this.data += line.slice(5).trimStart();

			if (this.data.length > 8192) throw oversized();
		}

		if (this.pending.length > 65536) throw oversized();
	}
}

function oversized() {
	return new CliError("Discovery event exceeds its limit.", "invalid_discovery_event");
}

export async function* discoveryEvents(response: Response, signal: AbortSignal) {
	if (!response.body) throw new CliError("Discovery stream has no body.", "discovery_unavailable");
	const reader = response.body.getReader();

	const decoder = new TextDecoder(),
		frames = new EventFrames();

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
