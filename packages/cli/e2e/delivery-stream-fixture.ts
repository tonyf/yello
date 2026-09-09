import {
	type DeliveryBatch,
	type DeliveryCursor,
	type DeliveryStreamEvent,
	DeliveryStreamRequest,
} from "@yellobook/server/delivery-protocol";
import { RUNTIME_TEST_POLL_MS, WORKER_ORPHAN_MS } from "../src/lib/delivery/constants";

// Mutable snapshots let the real harness receive messages after its baseline commits.
export async function fixtureDeliveryStream(
	request: Request,
	identity: { identityId: string; runtimeId: string },
	snapshot: () => DeliveryBatch[],
	failure: () => string | undefined = () => undefined,
	beforeSources?: () => Promise<void>,
	readFailure?: (cursor: DeliveryCursor) => string | undefined,
) {
	const input = DeliveryStreamRequest.parse(await request.json());
	const abort = new AbortController();
	const stop = () => abort.abort();
	request.signal.addEventListener("abort", stop, { once: true });
	if (request.signal.aborted) stop();
	const cursors = new Map(input.checkpoints.map((source) => [source.chatId, source]));
	let failedChat: string | undefined;
	const encoder = new TextEncoder();
	const expires = Date.now() + WORKER_ORPHAN_MS;
	function checkSource(cursor: DeliveryCursor, batch: DeliveryBatch) {
		failedChat = cursor.chatId;
		if (cursor.generation !== batch.source.generation) throw new Error("source_changed");
		if (BigInt(cursor.position) > BigInt(batch.tail)) throw new Error("source_rewound");
		if (BigInt(cursor.position) < BigInt(batch.start)) throw new Error("source_gap");
	}
	async function* initialize(): AsyncGenerator<DeliveryStreamEvent> {
		const available = snapshot();
		const missing = input.checkpoints.find(
			(cursor) => !available.some((batch) => batch.source.chatId === cursor.chatId),
		);
		if (missing) {
			failedChat = missing.chatId;
			throw new Error("source_unauthorized");
		}
		for (const batch of available) {
			const source = cursors.get(batch.source.chatId) ?? {
				...batch.source,
				position: input.start === "tail" ? batch.tail : "0",
			};
			checkSource(source, batch);
			cursors.set(source.chatId, source);
			yield { type: "source", source };
		}
	}
	async function* updates(): AsyncGenerator<DeliveryStreamEvent> {
		failedChat = undefined;
		const globalFailure = failure();
		if (globalFailure) throw new Error(globalFailure);
		for (const batch of snapshot()) {
			let cursor = cursors.get(batch.source.chatId);
			if (!cursor) {
				cursor = { ...batch.source, position: "0" };
				cursors.set(cursor.chatId, cursor);
				yield { type: "source", source: cursor };
			}
			checkSource(cursor, batch);
			const code = readFailure?.(cursor);
			if (code) throw new Error(code);
			for (let position = BigInt(cursor.position); position < BigInt(batch.end); position++) {
				const end = String(position + 1n);
				yield {
					type: "batch",
					batch: {
						...batch,
						start: String(position),
						end,
						messages: batch.messages.filter((message) => message.position === String(position)),
					},
				};
				cursors.set(cursor.chatId, { ...cursor, position: end });
			}
		}
	}
	async function* events(): AsyncGenerator<DeliveryStreamEvent> {
		try {
			yield { type: "hello", ...identity };
			await beforeSources?.();
			yield* initialize();
			yield { type: "initialized" };
			while (!abort.signal.aborted && Date.now() < expires) {
				yield* updates();
				yield { type: "heartbeat" };
				await Bun.sleep(RUNTIME_TEST_POLL_MS);
			}
		} catch (error) {
			yield {
				type: "error",
				code: error instanceof Error ? error.message : "source_changed",
				message: "Fixture source failed.",
				retryable: false,
				...(failedChat ? { chatId: failedChat } : {}),
			};
		} finally {
			request.signal.removeEventListener("abort", stop);
		}
	}
	const iterator = events();
	return new Response(
		new ReadableStream<Uint8Array>({
			async pull(controller) {
				const result = await iterator.next();
				if (result.done) controller.close();
				else
					controller.enqueue(
						encoder.encode(`event: ${result.value.type}\ndata: ${JSON.stringify(result.value)}\n\n`),
					);
			},
			async cancel() {
				abort.abort();
				await iterator.return(undefined);
			},
		}),
		{ headers: { "content-type": "text/event-stream" } },
	);
}
