import type {
	DeliveryBatch,
	DeliveryCursor,
	DeliveryStreamEvent,
	DeliveryStreamRequest,
} from "@yellobook/server/delivery-protocol";

/** A live loopback SSE fixture. Production follows S2 read sessions; this fixture observes mutable test arrays. */
export async function fixtureDeliveryStream(
	request: Request,
	identity: { identityId: string; runtimeId: string },
	snapshot: () => DeliveryBatch[],
	failure: () => string | undefined = () => undefined,
	beforeSources?: () => Promise<void>,
	readFailure?: (cursor: DeliveryCursor) => string | undefined,
) {
	const input = (await request.json()) as DeliveryStreamRequest;
	const abort = new AbortController();
	const stop = () => abort.abort();
	request.signal.addEventListener("abort", stop, { once: true });
	if (request.signal.aborted) stop();
	const cursors = new Map(input.checkpoints.map((source) => [source.chatId, source]));
	function assertSource(source?: DeliveryCursor, batch?: DeliveryBatch) {
		const code = failure();
		if (code) throw new Error(code);
		if (source && batch && source.generation !== batch.source.generation) throw new Error("source_changed");
		if (source && batch && BigInt(source.position) > BigInt(batch.tail)) throw new Error("source_rewound");
	}
	async function* initialize(): AsyncGenerator<DeliveryStreamEvent> {
		const available = snapshot();
		if (input.checkpoints.some((cursor) => !available.some((batch) => batch.source.chatId === cursor.chatId)))
			throw new Error("source_unauthorized");
		for (const batch of available) {
			const saved = cursors.get(batch.source.chatId);
			assertSource(saved, batch);
			const source = saved ?? { ...batch.source, position: input.start === "tail" ? batch.tail : "0" };
			cursors.set(source.chatId, source);
			yield { type: "source", source };
		}
	}
	async function* updates(): AsyncGenerator<DeliveryStreamEvent> {
		assertSource();
		for (const batch of snapshot()) {
			let cursor = cursors.get(batch.source.chatId);
			if (!cursor) {
				cursor = { ...batch.source, position: "0" };
				cursors.set(cursor.chatId, cursor);
				yield { type: "source", source: cursor };
			}
			const code = readFailure?.(cursor);
			if (code) throw new Error(code);
			if (cursor.position === batch.end) continue;
			yield {
				type: "batch",
				batch: {
					...batch,
					start: cursor.position,
					messages: batch.messages.filter((message) => BigInt(message.position) >= BigInt(cursor.position)),
				},
			};
			cursors.set(cursor.chatId, { ...cursor, position: batch.end });
		}
	}
	const pause = () =>
		new Promise<void>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				abort.signal.removeEventListener("abort", finish);
				resolve();
			};
			const timer = setTimeout(finish, 25);
			abort.signal.addEventListener("abort", finish, { once: true });
			if (abort.signal.aborted) finish();
		});
	async function* events(): AsyncGenerator<DeliveryStreamEvent> {
		try {
			yield { type: "hello", ...identity };
			await beforeSources?.();
			yield* initialize();
			yield { type: "initialized" };
			while (!abort.signal.aborted) {
				yield* updates();
				await pause();
			}
		} catch (error) {
			yield {
				type: "error",
				code: error instanceof Error ? error.message : "source_changed",
				message: "Source replaced",
				retryable: false,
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
						new TextEncoder().encode(`event: ${result.value.type}\ndata: ${JSON.stringify(result.value)}\n\n`),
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
