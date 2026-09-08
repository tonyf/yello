import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";

export const SSE_HEADERS = { "content-type": "text/event-stream" };
export function wire(events: DeliveryStreamEvent[]) {
	return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}
export function streamResponse(events: DeliveryStreamEvent[]) {
	return new Response(wire(events), { headers: SSE_HEADERS });
}
export function controlledStream(prefix = "") {
	let controller: ReadableStreamDefaultController<Uint8Array>;
	let closed = false;
	const body = new ReadableStream<Uint8Array>({
		start(value) {
			controller = value;
			if (prefix) value.enqueue(new TextEncoder().encode(prefix));
		},
		cancel() {
			closed = true;
		},
	});
	return {
		response: new Response(body, { headers: SSE_HEADERS }),
		send: (text: string) => {
			if (!closed) controller.enqueue(new TextEncoder().encode(text));
		},
		end: () => {
			if (!closed) controller.close();
			closed = true;
		},
	};
}
export function chunkedResponse(chunks: Uint8Array[]) {
	let index = 0;
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(controller) {
				const chunk = chunks[index++];
				if (chunk) controller.enqueue(chunk);
				else controller.close();
			},
		}),
		{ headers: SSE_HEADERS },
	);
}
export function fakeFetch(
	respond: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
	return Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => respond(input, init), {
		preconnect: () => {},
	});
}
