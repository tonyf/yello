import type { AgentAuthClient } from "@auth/agent";
import {
	type DeliveryCursor,
	type DeliveryIdentity,
	DeliveryStreamEvent,
	DeliveryStreamRequest,
} from "@yellobook/server/delivery-protocol";
import { normalizeServerUrl } from "@/lib/server-url";
import { DECODE_SLICE_BYTES, MAX_ERROR_BODY_BYTES, MAX_FRAME_BYTES, STREAM_TIMEOUT_MS } from "./constants";
import { DeliveryFailure } from "./errors";

/** Runtime-scoped SSE connections. Durable progress always comes from the receiver journal. */
export class HttpDeliveryClient {
	private readonly origin: string;
	private readonly connections = new Set<AbortController>();
	constructor(
		private readonly receiver: DeliveryIdentity & { id: string; serverUrl: string },
		private readonly auth: Pick<AgentAuthClient, "signJwt">,
		private readonly fetcher: typeof fetch = fetch,
	) {
		this.origin = normalizeServerUrl(receiver.serverUrl);
	}

	close() {
		for (const abort of this.connections) abort.abort();
		this.connections.clear();
	}

	/** One authorized handshake proves the runtime still identifies the receiver's identity. */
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
			for await (const event of events) if (event.type === "source" && event.source.chatId === cursor.chatId) return;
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
		try {
			const response = await withDeadline(abort, "Delivery connection timed out", async () => {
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
				}).catch((error: unknown) => {
					throw transportFailure(`Delivery connection failed: ${error instanceof Error ? error.message : error}`);
				});
				if (!response.ok) throw responseFailure(response, await boundedJson(response));
				return response;
			});
			if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream") || !response.body)
				throw protocolFailure("Expected a delivery event stream");
			reader = response.body.getReader();
			const validator = new StreamValidator(this.receiver, request);
			for await (const frame of frames(reader, abort)) yield validator.accept(frame);
			throw transportFailure("Delivery stream disconnected; reconnect from saved checkpoints");
		} catch (error) {
			throw error instanceof DeliveryFailure && sourceRecovery.has(error.code)
				? withRecoveryHint(error, this.receiver.id)
				: error;
		} finally {
			abort.abort();
			this.connections.delete(abort);
			await reader?.cancel().catch(() => {});
		}
	}
}

function withRecoveryHint(error: DeliveryFailure, receiverId: string) {
	const tail = sourceRecovery.get(error.code) === "tail" ? " --reset-to-tail (skips existing history)" : "";
	return new DeliveryFailure(
		`${error.message}. Inspect saved chats with yello delivery status --receiver ${receiverId}. Pause the receiver, then use yello delivery forget-source --receiver ${receiverId} --chat <affected-chat-id>${tail} before resuming.`,
		error.code,
		error.disposition,
		error.retryAfterMs,
	);
}

async function withDeadline<T>(abort: AbortController, message: string, operation: () => Promise<T>) {
	const timer = setTimeout(() => abort.abort(transportFailure(message, "request_timeout")), STREAM_TIMEOUT_MS);
	try {
		return await operation();
	} catch (error) {
		throw abort.signal.aborted && abort.signal.reason instanceof DeliveryFailure ? abort.signal.reason : error;
	} finally {
		clearTimeout(timer);
	}
}

/** Enforces the handshake, source, and batch contract of one subscription. */
class StreamValidator {
	private first = true;
	private initialized = false;
	private readonly requested: Map<string, DeliveryCursor>;
	private readonly known = new Map<string, DeliveryCursor>();
	constructor(
		private readonly receiver: DeliveryIdentity,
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
		switch (event.type) {
			case "source":
				this.source(event.source);
				break;
			case "initialized":
				if (this.initialized || this.requested.size)
					throw protocolFailure("Delivery initialization omitted saved sources");
				this.initialized = true;
				break;
			case "batch":
				this.batch(event.batch);
				break;
		}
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

/** Splits transport chunks into SSE frames lazily, bounding both decode work and the unfinished frame. */
class FrameDecoder {
	private readonly decoder = new TextDecoder("utf-8", { fatal: true });
	private buffer = "";
	*push(chunk: Uint8Array): Generator<unknown> {
		for (let offset = 0; offset < chunk.byteLength; offset += DECODE_SLICE_BYTES) {
			try {
				this.buffer += this.decoder.decode(chunk.subarray(offset, offset + DECODE_SLICE_BYTES), { stream: true });
			} catch {
				throw protocolFailure("Delivery event is not UTF-8");
			}
			for (let boundary = this.buffer.match(/\r?\n\r?\n/); boundary; boundary = this.buffer.match(/\r?\n\r?\n/)) {
				const index = boundary.index ?? 0;
				const frame = parseFrame(this.buffer.slice(0, index));
				this.buffer = this.buffer.slice(index + boundary[0].length);
				if (frame !== undefined) yield frame;
			}
			// Exclude only a possible delimiter suffix from the unfinished-frame limit.
			const suffix = this.buffer.match(/(?:\r\n\r|\r\n|\n\r|\r|\n)$/)?.[0].length ?? 0;
			if (Buffer.byteLength(this.buffer) - suffix > MAX_FRAME_BYTES)
				throw protocolFailure("Delivery event exceeds the size limit");
		}
	}
}

async function* frames(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	abort: AbortController,
): AsyncGenerator<unknown> {
	const decoder = new FrameDecoder();
	while (!abort.signal.aborted) {
		const chunk = await withDeadline(abort, "Delivery heartbeat timed out", () =>
			reader.read().catch((error: unknown) => {
				throw transportFailure(`Delivery stream read failed: ${error instanceof Error ? error.message : error}`);
			}),
		);
		if (chunk.done) return;
		yield* decoder.push(chunk.value);
	}
	throw abort.signal.reason instanceof DeliveryFailure
		? abort.signal.reason
		: transportFailure("Delivery stream closed");
}

async function boundedJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) return {};
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (let read = await reader.read(); !read.done; read = await reader.read()) {
			size += read.value.byteLength;
			if (size > MAX_ERROR_BODY_BYTES) throw protocolFailure("Delivery response exceeds the size limit");
			chunks.push(read.value);
		}
		try {
			return JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			return {};
		}
	} finally {
		await reader.cancel().catch(() => undefined);
	}
}

function retryAfterMs(header: string | null) {
	if (!header) return 0;
	const seconds = Number(header);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const at = Date.parse(header);
	return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
}

function responseFailure(response: Response, value: unknown) {
	const body = (value && typeof value === "object" ? value : {}) as { error?: unknown; message?: unknown };
	const retry = [408, 425, 429].includes(response.status) || response.status >= 500;
	return new DeliveryFailure(
		typeof body.message === "string" ? body.message : `Delivery API returned ${response.status}`,
		typeof body.error === "string" ? body.error : "delivery_http_error",
		retry ? "retry" : "stop",
		retryAfterMs(response.headers.get("retry-after")),
	);
}

const protocolFailure = (message: string) => new DeliveryFailure(message, "delivery_protocol_error", "stop");
const transportFailure = (message: string, code = "delivery_disconnected") =>
	new DeliveryFailure(message, code, "retry");
export const sourceRecovery = new Map<string, "forget" | "tail">([
	["source_unauthorized", "forget"],
	["source_missing", "forget"],
	["source_changed", "forget"],
	["source_rewound", "forget"],
	["source_gap", "tail"],
	["source_record_invalid", "tail"],
]);
