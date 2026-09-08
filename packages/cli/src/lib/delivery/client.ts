import type { AgentAuthClient } from "@auth/agent";
import { type DeliveryCursor, DeliveryStreamEvent, DeliveryStreamRequest } from "@yellobook/server/delivery-protocol";
import { normalizeServerUrl } from "@/lib/server-url";
import { DeliveryFailure, sourceRecovery } from "./errors";
import type { DeliveryClient, Receiver } from "./types";

/** Runtime-scoped SSE connections; durable progress always comes from the receiver journal. */
export class HttpDeliveryClient implements DeliveryClient {
	private readonly origin: string;
	private readonly connections = new Set<AbortController>();
	constructor(
		private readonly receiver: Receiver,
		private readonly auth: Pick<AgentAuthClient, "signJwt">,
		private readonly fetcher: typeof fetch = fetch,
	) {
		this.origin = normalizeServerUrl(receiver.serverUrl);
	}

	close() {
		for (const abort of this.connections) abort.abort();
		this.connections.clear();
	}

	/** A fresh authorized handshake also protects actions while native receipt is pending. */
	async check() {
		const events = this.subscribe({ start: "resume", checkpoints: [] });
		try {
			await events.next();
		} finally {
			await events.return(undefined);
		}
	}

	/** Revalidate a captured source before and after fetching its body through the chat API. */
	async validate(cursor: DeliveryCursor) {
		const events = this.subscribe({ start: "resume", checkpoints: [cursor] });
		try {
			for await (const event of events) {
				if (event.type === "source" && event.source.chatId === cursor.chatId) return;
			}
			throw protocolFailure("The subscription omitted the captured chat");
		} finally {
			await events.return(undefined);
		}
	}

	/** Capture only the requested chat's current tail; never infer it from an earlier stream failure. */
	async tail(chatId: string): Promise<DeliveryCursor> {
		const events = this.subscribe({ start: "tail", checkpoints: [] });
		try {
			for await (const event of events) {
				if (event.type === "source" && event.source.chatId === chatId) return event.source;
				if (event.type === "initialized") break;
			}
			throw new DeliveryFailure("This chat is unavailable to the assigned identity.", "source_unauthorized", "stop");
		} finally {
			await events.return(undefined);
		}
	}

	async *subscribe(input: DeliveryStreamRequest): AsyncGenerator<DeliveryStreamEvent> {
		const request = DeliveryStreamRequest.parse(input);
		const abort = new AbortController();
		this.connections.add(abort);
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			timer = setTimeout(
				() => abort.abort(new DOMException("Delivery connection timed out", "TimeoutError")),
				20_000,
			);
			const { token } = await this.auth.signJwt({
				agentId: this.receiver.runtimeId,
				capabilities: ["chats:list", "chats:read"],
			});
			const response = await this.fetcher(`${this.origin}/api/delivery/stream`, {
				method: "POST",
				redirect: "manual",
				signal: abort.signal,
				headers: {
					authorization: `Bearer ${token}`,
					accept: "text/event-stream",
					"content-type": "application/json",
				},
				body: JSON.stringify(request),
			});
			if (!response.ok) throw responseFailure(response, await boundedJson(response));
			clearTimeout(timer);
			if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream") || !response.body)
				throw protocolFailure("Expected a delivery event stream");
			reader = response.body.getReader();
			const validator = new StreamValidator(this.receiver, request);
			for await (const frame of frames(reader, abort)) yield validator.accept(frame);
			throw new DeliveryFailure(
				"Delivery stream disconnected; reconnect from saved checkpoints",
				"delivery_disconnected",
				"retry",
			);
		} catch (error) {
			if (error instanceof DeliveryFailure && sourceRecovery.has(error.code))
				throw new DeliveryFailure(
					`${error.message}. Inspect saved chats with yello delivery status --receiver ${this.receiver.id}. Pause the receiver, then use yello delivery forget-source --receiver ${this.receiver.id} --chat <affected-chat-id>${sourceRecovery.get(error.code) === "tail" ? " --reset-to-tail (skips existing history)" : ""} before resuming. Submitted batches must be resolved first.`,
					error.code,
					error.disposition,
					error.retryAfterMs,
				);
			throw error;
		} finally {
			clearTimeout(timer);
			abort.abort();
			this.connections.delete(abort);
			await reader?.cancel().catch(() => {});
		}
	}
}

function protocolFailure(message: string) {
	return new DeliveryFailure(message, "delivery_protocol_error", "stop");
}

class StreamValidator {
	private first = true;
	private initialized = false;
	private readonly requested: Map<string, DeliveryCursor>;
	private readonly known = new Map<string, DeliveryCursor>();
	constructor(
		private readonly receiver: Receiver,
		request: DeliveryStreamRequest,
	) {
		this.requested = new Map(request.checkpoints.map((cursor) => [cursor.chatId, cursor]));
	}
	accept(frame: unknown): DeliveryStreamEvent {
		const parsed = DeliveryStreamEvent.safeParse(frame);
		if (!parsed.success) throw protocolFailure("Invalid delivery event");
		const event = parsed.data;
		if (event.type === "error")
			throw new DeliveryFailure(event.message, event.code, event.retryable ? "retry" : "stop");
		this.handshake(event);
		if (event.type === "source") this.source(event.source);
		if (event.type === "initialized") {
			if (this.initialized || this.requested.size)
				throw protocolFailure("Delivery initialization omitted saved sources");
			this.initialized = true;
		}
		if (event.type === "batch") this.batch(event.batch);
		return event;
	}
	private handshake(event: DeliveryStreamEvent) {
		if (!this.first) {
			if (event.type === "hello") throw protocolFailure("Repeated delivery handshake");
			return;
		}
		if (event.type !== "hello") throw protocolFailure("Delivery stream omitted its identity handshake");
		if (event.identityId !== this.receiver.identityId || event.runtimeId !== this.receiver.runtimeId)
			throw new DeliveryFailure(
				"Receiver credentials now identify a different runtime or identity",
				"receiver_identity_changed",
				"stop",
			);
		this.first = false;
	}
	private source(source: DeliveryCursor) {
		if (this.known.has(source.chatId)) throw protocolFailure("Repeated source in delivery stream");
		const saved = this.requested.get(source.chatId);
		if (saved && (saved.generation !== source.generation || saved.position !== source.position))
			throw protocolFailure("Delivery source does not match its saved checkpoint");
		this.known.set(source.chatId, source);
		this.requested.delete(source.chatId);
	}
	private batch(batch: Extract<DeliveryStreamEvent, { type: "batch" }>["batch"]) {
		const source = this.known.get(batch.source.chatId);
		if (
			!this.initialized ||
			!source ||
			source.generation !== batch.source.generation ||
			source.position !== batch.start
		)
			throw protocolFailure("Delivery batch does not continue its source checkpoint");
		if (BigInt(batch.end) <= BigInt(batch.start) || BigInt(batch.tail) < BigInt(batch.end))
			throw protocolFailure("Delivery batch has an invalid scanned range");
		this.known.set(source.chatId, { ...source, position: batch.end });
	}
}

function parseFrame(frame: string): unknown | undefined {
	if (Buffer.byteLength(frame) > 64 * 1024) throw protocolFailure("Delivery event exceeds the size limit");
	const data = frame
		.split(/\r?\n/)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).replace(/^ /, ""))
		.join("\n");
	if (!data) return undefined;
	try {
		return JSON.parse(data);
	} catch {
		throw protocolFailure("Invalid delivery event JSON");
	}
}

class FrameDecoder {
	private readonly decoder = new TextDecoder("utf-8", { fatal: true });
	private buffer = "";
	*push(chunk: Uint8Array): Generator<unknown> {
		// HTTP may coalesce any number of valid frames. Bound decoding work and the
		// unfinished frame, then yield lazily instead of queueing every parsed event.
		for (let offset = 0; offset < chunk.byteLength; offset += 8192) {
			try {
				this.buffer += this.decoder.decode(chunk.subarray(offset, offset + 8192), { stream: true });
			} catch {
				throw protocolFailure("Delivery event is not UTF-8");
			}
			let boundary = this.buffer.match(/\r?\n\r?\n/);
			while (boundary) {
				const index = boundary.index ?? 0;
				const frame = parseFrame(this.buffer.slice(0, index));
				this.buffer = this.buffer.slice(index + boundary[0].length);
				if (frame !== undefined) yield frame;
				boundary = this.buffer.match(/\r?\n\r?\n/);
			}
			// Exclude only a possible delimiter suffix from the unfinished frame limit.
			const suffix = this.buffer.match(/(?:\r\n\r|\r\n|\n\r|\r|\n)$/)?.[0].length ?? 0;
			if (Buffer.byteLength(this.buffer) - suffix > 64 * 1024)
				throw protocolFailure("Delivery event exceeds the size limit");
		}
	}
}

async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>, abort: AbortController) {
	const timer = setTimeout(
		() => abort.abort(new DOMException("Delivery heartbeat timed out", "TimeoutError")),
		20_000,
	);
	try {
		return await reader.read();
	} finally {
		clearTimeout(timer);
	}
}
async function* frames(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	abort: AbortController,
): AsyncGenerator<unknown> {
	const decoder = new FrameDecoder();
	while (!abort.signal.aborted) {
		const chunk = await readChunk(reader, abort);
		if (chunk.done) return;
		for (const frame of decoder.push(chunk.value)) yield frame;
	}
	abort.signal.throwIfAborted();
}

async function boundedJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new DeliveryFailure("Delivery API returned an empty response", "delivery_protocol_error", "stop");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 256 * 1024)
				throw new DeliveryFailure("Delivery response exceeds the size limit", "delivery_protocol_error", "stop");
			chunks.push(value);
		}
		try {
			return JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			if (!response.ok) return {};
			throw new DeliveryFailure("Delivery API returned invalid JSON", "delivery_protocol_error", "stop");
		}
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

function responseFailure(response: Response, value: unknown) {
	const error = (value && typeof value === "object" ? value : {}) as { error?: unknown; message?: unknown };
	const retry = [408, 425, 429].includes(response.status) || response.status >= 500;
	const retryHeader = response.headers.get("retry-after");
	const seconds = Number(retryHeader);
	const retryAfter =
		retryHeader && Number.isFinite(seconds)
			? seconds * 1000
			: Math.max(0, Date.parse(retryHeader ?? "") - Date.now());
	return new DeliveryFailure(
		typeof error.message === "string" ? error.message : `Delivery API returned ${response.status}`,
		typeof error.error === "string" ? error.error : "delivery_http_error",
		retry ? "retry" : "stop",
		Number.isFinite(retryAfter) ? retryAfter : 0,
	);
}
