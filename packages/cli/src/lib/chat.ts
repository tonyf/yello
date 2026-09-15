import { type ChatStreamEvent, parseChatRecord, parseChatStreamBlock } from "@yellobook/server/chat-protocol";
import { CliError } from "@/lib/json-output";

export type { ChatStreamEvent };

export { parseChatRecord };

export async function* parseChatStream(response: Response, signal: AbortSignal): AsyncGenerator<ChatStreamEvent> {
	const reader = response.body?.getReader();

	if (!reader) throw new CliError("Chat stream response had no body.", "invalid_stream_response", 502);
	const decoder = new TextDecoder();
	let buffer = "";

	try {
		while (!signal.aborted) {
			const { done, value } = await reader.read();
			buffer += decoder.decode(value, { stream: !done });
			buffer = buffer.replace(/\r\n/g, "\n");
			let boundary = buffer.indexOf("\n\n");

			while (boundary >= 0) {
				const record = parseChatStreamBlock(buffer.slice(0, boundary));
				buffer = buffer.slice(boundary + 2);

				if (record) yield record;
				boundary = buffer.indexOf("\n\n");
			}

			if (done) {
				const record = parseChatStreamBlock(buffer);

				if (record) yield record;

				return;
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
