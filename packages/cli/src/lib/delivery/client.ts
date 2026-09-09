import { type DeliveryCursor, DeliveryStreamEvent, DeliveryStreamRequest } from "@yellobook/server/delivery-protocol";
import { FileAgentStorage } from "@/lib/agent-storage";
import { createAgentAuthClient } from "@/lib/runtime";
import { normalizeServerUrl } from "@/lib/server-url";
import { CliError } from "../json-output";
import {
	CONNECT_TIMEOUT_MS,
	DECODE_SLICE_BYTES,
	MAX_ERROR_BODY_BYTES,
	MAX_FRAME_BYTES,
	RETRY_MAX_MS,
	STREAM_TIMEOUT_MS,
} from "./constants";
import { DeliveryFailure, type Disposition, FAILURE_DISPOSITIONS } from "./errors";
import { DeliveryHttpError } from "./schemas";
import type { ReceiverRow } from "./types";

export type StreamOptions = { signal?: AbortSignal; deadline?: number };
export type Subscription = AsyncIterableIterator<DeliveryStreamEvent> & { close(): void };
export type StreamClient = Pick<DeliveryClient, "subscribe" | "handshake">;
export type Credentials = () => Promise<string>;

export class DeliveryClient {
	private readonly connections = new Set<AbortController>();
	constructor(
		private readonly receiver: Pick<ReceiverRow, "id" | "server_url" | "runtime_id">,
		private readonly credentials: Credentials = async () => {
			const storage = new FileAgentStorage();
			if (!(await storage.getAgentConnection(receiver.runtime_id)))
				throw new DeliveryFailure(
					"The receiver's runtime credentials are unavailable.",
					"delivery_unauthorized",
					"stop",
				);
			const auth = createAgentAuthClient(storage, {}, receiver.server_url);
			try {
				const { token } = await auth.signJwt({
					agentId: receiver.runtime_id,
					capabilities: ["chats:list", "chats:read"],
				});
				return token;
			} finally {
				auth.destroy();
			}
		},
		private readonly fetcher: typeof fetch = fetch,
	) {}

	close() {
		for (const abort of this.connections) abort.abort();
	}

	subscribe(input: DeliveryStreamRequest, options: StreamOptions = {}): Subscription {
		const abort = new AbortController();
		const cancel = () => abort.abort(options.signal?.reason);
		options.signal?.addEventListener("abort", cancel, { once: true });
		if (options.signal?.aborted) cancel();
		this.connections.add(abort);
		const cleanup = () => {
			abort.signal.removeEventListener("abort", cleanup);
			abort.abort();
			options.signal?.removeEventListener("abort", cancel);
			this.connections.delete(abort);
		};
		abort.signal.addEventListener("abort", cleanup, { once: true });
		if (abort.signal.aborted) cleanup();
		const iterator = this.events(input, options.deadline, abort);
		let pending = false;
		return {
			[Symbol.asyncIterator]() {
				return this;
			},
			next: async () => {
				// Concurrent reads would queue invisible work behind the caller's retained event.
				if (pending)
					throw new DeliveryFailure(
						"Only one stream read may be outstanding.",
						"stream_contract_violation",
						"stop",
					);
				pending = true;
				try {
					const result = await iterator.next();
					if (result.done) cleanup();
					return result;
				} catch (error) {
					cleanup();
					if (!(error instanceof DeliveryFailure))
						throw new DeliveryFailure("Delivery attempt failed.", "internal_error", "stop");
					const recoveryHints: Record<string, string> = {
						source_unauthorized: "",
						source_missing: "",
						source_changed: "",
						source_rewound: "",
						source_gap: " --reset-to-tail",
					};
					if (error.chatId && Object.hasOwn(recoveryHints, error.code))
						throw new DeliveryFailure(
							`${error.message} Run yello delivery forget-source --receiver ${this.receiver.id} --chat ${error.chatId}${recoveryHints[error.code]}.`,
							error.code,
							error.disposition,
							error.retryAfterMs,
							error.chatId,
						);
					throw error;
				} finally {
					pending = false;
				}
			},
			return: async () => {
				cleanup();
				return iterator.return(undefined);
			},
			close: () => {
				cleanup();
			},
		};
	}

	async handshake(request: DeliveryStreamRequest, options: StreamOptions = {}) {
		const events = this.subscribe(request, options);
		let hello: Extract<DeliveryStreamEvent, { type: "hello" }> | undefined;
		const sources: DeliveryCursor[] = [];
		try {
			for await (const event of events) {
				if (event.type === "hello") hello = event;
				if (event.type === "source") sources.push(event.source);
				if (event.type === "initialized" && hello) return { hello, sources };
			}
			throw new DeliveryFailure("Incomplete delivery handshake.", "stream_contract_violation", "stop");
		} finally {
			events.close();
			await events.return?.();
		}
	}

	private async *events(
		input: DeliveryStreamRequest,
		deadline: number | undefined,
		abort: AbortController,
	): AsyncGenerator<DeliveryStreamEvent> {
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		try {
			const parsed = DeliveryStreamRequest.safeParse(input);
			if (!parsed.success)
				throw new DeliveryFailure("Invalid subscription request.", "stream_contract_violation", "stop");
			const response = await bounded(
				abort,
				Math.min(deadline ?? Infinity, performance.now() + CONNECT_TIMEOUT_MS),
				async () => {
					const token = await this.credentials();
					return this.fetcher(`${normalizeServerUrl(this.receiver.server_url)}/api/delivery/stream`, {
						method: "POST",
						redirect: "manual",
						signal: abort.signal,
						headers: {
							authorization: `Bearer ${token}`,
							accept: "text/event-stream",
							"content-type": "application/json",
						},
						body: JSON.stringify(parsed.data),
					}).catch(() => {
						throw new DeliveryFailure("Delivery connection failed.", "delivery_unavailable", "retry");
					});
				},
			);
			if (response.ok) {
				if (
					response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream" ||
					!response.body
				)
					throw new DeliveryFailure("Expected a delivery event stream.", "stream_contract_violation", "stop");
				reader = response.body.getReader();
				yield* new FrameDecoder().read(reader, abort, deadline ?? Infinity);
				return;
			}
			const value = await bounded(
				abort,
				Math.min(deadline ?? Infinity, performance.now() + CONNECT_TIMEOUT_MS),
				() => boundedJson(response),
			);
			const { status } = response;
			const retry = [408, 425, 429].includes(status) || status >= 500;
			const fallbacks: Record<number, "delivery_unauthorized" | "delivery_capacity_exceeded"> = {
				401: "delivery_unauthorized",
				422: "delivery_capacity_exceeded",
			};
			const fallback = fallbacks[status] ?? (retry ? "delivery_unavailable" : "delivery_forbidden");
			const {
				error: code = fallback,
				message = `Delivery API returned ${status}.`,
				chatId,
			} = DeliveryHttpError.parse(value);
			const dispositions: Readonly<Record<string, Disposition>> = FAILURE_DISPOSITIONS;
			throw new DeliveryFailure(
				message,
				code,
				(Object.hasOwn(dispositions, code) ? dispositions[code] : undefined) ?? FAILURE_DISPOSITIONS[fallback],
				retryAfterMs(response.headers.get("retry-after")),
				chatId,
			);
		} finally {
			abort.abort();
			this.connections.delete(abort);
			await reader?.cancel().catch(() => undefined);
		}
	}
}

export async function bounded<T>(abort: AbortController, deadline: number, operation: () => Promise<T>): Promise<T> {
	// An already-resolved operation must not outrun an expired timer.
	if (performance.now() >= deadline)
		throw new DeliveryFailure("Delivery request timed out.", "request_timeout", "retry");

	let timer: ReturnType<typeof setTimeout> | undefined;
	let cancel: () => void = () => {};
	try {
		const result = await Promise.race([
			new Promise<never>((_, reject) => {
				cancel = () =>
					reject(
						abort.signal.reason instanceof DeliveryFailure
							? abort.signal.reason
							: new DeliveryFailure("Delivery stream closed.", "delivery_disconnected", "retry"),
					);
				abort.signal.addEventListener("abort", cancel, { once: true });
				timer = setTimeout(
					() => abort.abort(new DeliveryFailure("Delivery request timed out.", "request_timeout", "retry")),
					Math.max(0, deadline - performance.now()),
				);
				if (abort.signal.aborted) cancel();
			}),
			Promise.resolve().then(() => {
				if (abort.signal.aborted) throw abort.signal.reason;
				if (performance.now() >= deadline)
					throw new DeliveryFailure("Delivery request timed out.", "request_timeout", "retry");
				return operation();
			}),
		]);
		if (performance.now() >= deadline)
			throw new DeliveryFailure("Delivery request timed out.", "request_timeout", "retry");
		return result;
	} finally {
		clearTimeout(timer);
		abort.signal.removeEventListener("abort", cancel);
	}
}

class StreamValidator {
	private static readonly allowed = {
		hello: ["hello"],
		sources: ["source", "initialized"],
		initialized: ["source", "batch", "heartbeat"],
	};
	private stage: "hello" | "sources" | "initialized" = "hello";
	private readonly known = new Map<string, DeliveryCursor>();
	// A repeated source must restate the same cursor; readers act on the first one.
	private source(cursor: DeliveryCursor) {
		const seen = this.known.get(cursor.chatId);
		if (seen && (seen.generation !== cursor.generation || seen.position !== cursor.position))
			throw new DeliveryFailure("Conflicting duplicate source.", "stream_contract_violation", "stop");
		this.known.set(cursor.chatId, cursor);
	}
	accept(frame: unknown): DeliveryStreamEvent {
		const parsed = DeliveryStreamEvent.safeParse(frame);
		if (!parsed.success) throw new DeliveryFailure("Invalid delivery event.", "stream_contract_violation", "stop");

		const event = parsed.data;
		// Terminal server errors preserve known dispositions and unknown-code retry hints.
		if (event.type === "error") {
			const dispositions: Readonly<Record<string, Disposition>> = FAILURE_DISPOSITIONS;
			throw new DeliveryFailure(
				event.message,
				event.code,
				(Object.hasOwn(dispositions, event.code) ? dispositions[event.code] : undefined) ??
					(event.retryable ? "retry" : "stop"),
				event.code === "delivery_reconnect" ? 0 : undefined,
				event.chatId,
			);
		}

		// Sources may be discovered after initialization. Every other stage has one accepted grammar.
		if (!StreamValidator.allowed[this.stage].includes(event.type))
			throw new DeliveryFailure("Invalid delivery event order.", "stream_contract_violation", "stop");

		switch (event.type) {
			case "hello":
				this.stage = "sources";
				break;
			case "source":
				this.source(event.source);
				break;
			case "initialized":
				this.stage = "initialized";
				break;
		}
		if (event.type !== "batch") return event;

		// A batch must follow its source and advance exactly one record.
		const { batch } = event;
		if (
			!this.known.has(batch.source.chatId) ||
			BigInt(batch.end) !== BigInt(batch.start) + 1n ||
			batch.messages.length > 1
		)
			throw new DeliveryFailure("Invalid single-record delivery batch.", "stream_contract_violation", "stop");
		return event;
	}
}

function parseFrame(frame: string): unknown | undefined {
	const lines = frame.split(/\r?\n/);
	const data = lines
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).replace(/^ /, ""))
		.join("\n");
	if (!data) return undefined;
	try {
		const value: unknown = JSON.parse(data);
		const event = lines
			.filter((line) => line.startsWith("event:"))
			.at(-1)
			?.slice(6)
			.replace(/^ /, "");
		if (!value || typeof value !== "object" || !("type" in value) || event !== value.type)
			throw new Error("Event mismatch");
		return value;
	} catch {
		throw new DeliveryFailure("Invalid delivery event JSON or event name.", "stream_contract_violation", "stop");
	}
}

class FrameDecoder {
	private readonly decoder = new TextDecoder("utf-8", { fatal: true });
	private buffer = "";
	private bufferedBytes = 0;
	async *read(reader: ReadableStreamDefaultReader<Uint8Array>, abort: AbortController, deadline: number) {
		const validator = new StreamValidator();
		let expires = Math.min(deadline, performance.now() + CONNECT_TIMEOUT_MS);
		while (!abort.signal.aborted) {
			const chunk = await bounded(abort, expires, () =>
				reader.read().catch(() => {
					throw new DeliveryFailure("Delivery stream read failed.", "delivery_disconnected", "retry");
				}),
			);
			if (chunk.done) throw new DeliveryFailure("Delivery stream disconnected.", "delivery_disconnected", "retry");
			for (const frame of this.push(chunk.value)) {
				// Buffered data remains subject to the caller's absolute deadline.
				if (performance.now() >= deadline)
					throw new DeliveryFailure("Delivery request timed out.", "request_timeout", "retry");
				const event = validator.accept(frame);
				// Only a data frame proves liveness. Comments and partial data retain the old deadline.
				expires = Math.min(deadline, performance.now() + STREAM_TIMEOUT_MS);
				yield event;
			}
		}
		throw new DeliveryFailure("Delivery stream closed.", "delivery_disconnected", "retry");
	}

	*push(chunk: Uint8Array): Generator<unknown> {
		for (let offset = 0; offset < chunk.byteLength; offset += DECODE_SLICE_BYTES) {
			const slice = chunk.subarray(offset, offset + DECODE_SLICE_BYTES);
			this.bufferedBytes += slice.byteLength;
			try {
				this.buffer += this.decoder.decode(slice, { stream: true });
			} catch {
				throw new DeliveryFailure("Delivery event is not UTF-8.", "stream_contract_violation", "stop");
			}
			for (let boundary = this.buffer.match(/\r?\n\r?\n/); boundary; boundary = this.buffer.match(/\r?\n\r?\n/)) {
				const index = boundary.index ?? 0;
				if (Buffer.byteLength(this.buffer.slice(0, index)) > MAX_FRAME_BYTES)
					throw new DeliveryFailure("Delivery frame exceeds the limit.", "stream_frame_too_large", "stop");
				const frame = parseFrame(this.buffer.slice(0, index));
				this.bufferedBytes -= Buffer.byteLength(this.buffer.slice(0, index + boundary[0].length));
				this.buffer = this.buffer.slice(index + boundary[0].length);
				if (frame !== undefined) yield frame;
			}
			const suffix = this.buffer.match(/(?:\r\n\r|\r\n|\n\r|\r|\n)$/)?.[0].length ?? 0;
			if (this.bufferedBytes - suffix > MAX_FRAME_BYTES)
				throw new DeliveryFailure("Delivery frame exceeds the limit.", "stream_frame_too_large", "stop");
		}
	}
}

export async function boundedJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) return {};
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (let read = await reader.read(); !read.done; read = await reader.read()) {
			size += read.value.byteLength;
			if (size > MAX_ERROR_BODY_BYTES)
				throw new DeliveryFailure("Delivery error body exceeds the limit.", "stream_frame_too_large", "stop");
			chunks.push(read.value);
		}
		try {
			return JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			return {};
		}
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw new DeliveryFailure("Message response could not be read.", "delivery_unavailable", "retry");
	} finally {
		await reader.cancel().catch(() => undefined);
	}
}

export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
	if (!header?.trim()) return undefined;
	const seconds = Number(header);
	const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
	return Number.isFinite(delay) ? Math.min(RETRY_MAX_MS, Math.max(0, delay)) : undefined;
}
