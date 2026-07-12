import { consumeS2SseText, type S2Batch, type S2ChatAccess } from "@yellobook/core";

export type ResilientS2StreamOptions = {
	chatId: string;
	getAccess: () => Promise<S2ChatAccess>;
	onBatch: (batch: S2Batch, access: S2ChatAccess) => Promise<void>;
	signal: AbortSignal;
	fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	baseBackoffMs?: number;
	maxBackoffMs?: number;
};

/** Reconnect an S2 chat stream after EOF/errors without reordering async batches. */
export async function runResilientS2Stream(options: ResilientS2StreamOptions) {
	const fetchImpl = options.fetch ?? fetch;
	let nextSeq = 0;
	let failures = 0;

	while (!options.signal.aborted) {
		try {
			const access = await options.getAccess();
			const url = `${access.endpoint}/v1/streams/${encodeURIComponent(access.stream)}/records?seq_num=${nextSeq}&clamp=true`;
			const res = await fetchImpl(url, {
				headers: {
					Authorization: `Bearer ${access.accessToken}`,
					Accept: "text/event-stream",
				},
				signal: options.signal,
			});
			if (!res.ok || !res.body) throw new Error(`S2 read failed with ${res.status}`);

			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			while (!options.signal.aborted) {
				const { done, value } = await reader.read();
				if (done) throw new Error("S2 stream ended");
				const batches: S2Batch[] = [];
				buffer = consumeS2SseText(buffer, decoder.decode(value, { stream: true }), (batch) => {
					batches.push(batch);
				});
				for (const batch of batches) {
					await options.onBatch(batch, access);
					for (const record of batch.records) nextSeq = Math.max(nextSeq, record.seq_num + 1);
					if (batch.tail) nextSeq = Math.max(nextSeq, batch.tail.seq_num);
				}
				if (batches.length > 0) failures = 0;
			}
		} catch {
			if (options.signal.aborted) return;
			failures += 1;
			const backoff = Math.min(options.maxBackoffMs ?? 10_000, (options.baseBackoffMs ?? 250) * 2 ** (failures - 1));
			await abortableSleep(backoff, options.signal);
		}
	}
}

function abortableSleep(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
		signal.addEventListener("abort", done, { once: true });
	});
}
