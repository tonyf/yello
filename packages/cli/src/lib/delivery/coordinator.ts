import { createHash, randomUUID } from "node:crypto";
import {
	API_BODY_LIMIT_BYTES,
	type AppendOperation,
	type Direction,
	type PositionedRecord,
	type Receipt,
	type WriterProof,
} from "@yellobook/server/directional-protocol";
import { CliError } from "@/lib/json-output";
import { definiteRuleRejection } from "@/lib/outbound-rules";
import type { PiiDetector } from "@/lib/privacy/detect";
import { requestScope } from "@/lib/request";
import { assertCommandActive } from "./command-budget";
import { DELIVERY_INSTRUCTIONS } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter } from "./offer";

export type Inspection = { own: Direction; peer: Direction; tail: string; peerTail: string; receipt: Receipt | null };

export type Batch = {
	id: string;
	handle: string;
	start: string;
	end: string;
	messages: PositionedRecord[];
	presented: boolean;
	attempts: number;
	lastAttempt: number | null;
};

export type Writer = { ownerId: string; fencingToken: string; nextPosition: string };

/** One instance per chat. All correctness state is disposable memory. */
export class DeliveryCoordinator {
	private queue = Promise.resolve();
	private operations = 0;
	private receiving = true;
	private pending: PositionedRecord[] = [];
	private bytes = 0;
	private firstAt = 0;
	private lastAt = 0;
	private scanPosition: string;
	private watermark: string;
	batch?: Batch;
	uncertain?: AppendOperation;
	paused = false;
	private readonly sent = new Map<string, { hash: string; result: { nextPosition: string; requestId: string } }>();
	private readonly completed = new Map<string, { handle: string; replyHash: string }>();
	constructor(
		readonly chatId: string,
		readonly inspection: Inspection,
		private writer: Writer,
		private readonly append: (input: AppendOperation) => Promise<{ nextPosition: string }>,
		private readonly validateWriter: (proof: WriterProof, signal?: AbortSignal) => Promise<void>,
		private readonly adapter: NativeAdapter | undefined,
		private readonly commandPrefix: string,
		private readonly detectPii: PiiDetector,
		private readonly now = Date.now,
		private readonly assertCurrent: () => void = () => {},
		private readonly receivingAllowed: () => boolean = () => adapter !== undefined,
		private readonly onBufferedChange: (delta: number) => void = () => {},
	) {
		this.watermark = inspection.receipt?.nextPosition ?? "0";
		this.scanPosition = this.watermark;
	}
	async settled() {
		await this.queue;
	}
	get nextReadPosition() {
		return this.scanPosition;
	}
	get blocked() {
		return this.paused || !!this.batch;
	}
	private serial<T>(operation: () => Promise<T>): Promise<T> {
		this.operations++;

		const result = this.queue.then(operation).finally(() => {
			this.operations--;
		});

		this.queue = result.then(
			() => {},
			() => {},
		);

		return result;
	}
	private assertSource(entry: PositionedRecord) {
		if (
			entry.direction.streamId !== this.inspection.peer.streamId ||
			entry.direction.generation !== this.inspection.peer.generation ||
			entry.direction.agentId !== this.inspection.peer.agentId ||
			entry.position !== this.scanPosition
		)
			throw new Error("source_gap_or_generation_changed");
		const record = entry.record;

		if (record && (record.chatId !== this.chatId || record.authorAgentId !== this.inspection.peer.agentId))
			throw new Error("invalid_source_record");
	}

	accept(entry: PositionedRecord): boolean {
		if (!this.adapter || this.blocked || !this.receiving) return false;
		this.assertSource(entry);
		const record = entry.record;
		const size = record?.type === "chat.message" ? Buffer.byteLength(record.message.content) : 0;

		if (this.pending.length && size + this.bytes > 65536) {
			this.seal();

			return false;
		}

		this.scanPosition = String(BigInt(entry.position) + 1n);

		if (record?.type !== "chat.message") return true;

		if (
			record.message.toAgentId !== this.inspection.own.agentId ||
			record.message.fromAgentId !== this.inspection.peer.agentId
		)
			throw new Error("invalid_message_recipient");

		if (!this.pending.length) this.firstAt = this.now();
		this.lastAt = this.now();
		this.bytes += size;
		this.pending.push(entry);
		this.onBufferedChange(size);

		if (this.pending.length >= 20 || this.bytes >= 65536) this.seal();

		return true;
	}
	private seal() {
		if (!this.pending.length || this.batch) return;

		const start = this.pending[0]?.position,
			end = this.scanPosition;

		const id = createHash("sha256")
			.update(
				JSON.stringify([this.chatId, this.inspection.own.agentId, this.inspection.peer.generation, start, end]),
			)
			.digest("hex");

		this.batch = {
			id,
			handle: randomUUID(),
			start,
			end,
			messages: this.pending,
			presented: false,
			attempts: 0,
			lastAttempt: null,
		};
		this.pending = [];
		this.bytes = 0;
	}
	get bufferedBytes() {
		return (
			this.bytes +
			(this.batch?.messages.reduce(
				(total, entry) =>
					total + (entry.record?.type === "chat.message" ? Buffer.byteLength(entry.record.message.content) : 0),
				0,
			) ?? 0)
		);
	}
	setReceiving(enabled: boolean) {
		this.receiving = enabled;

		if (!enabled) this.discardUnpresented();
	}
	private discardUnpresented() {
		if (this.batch?.presented) return;
		const released = this.bufferedBytes;
		this.pending = [];
		this.bytes = 0;
		this.firstAt = 0;
		this.lastAt = 0;
		this.batch = undefined;
		this.scanPosition = this.watermark;
		this.onBufferedChange(-released);
	}
	advanceTime() {
		if (this.pending.length && (this.now() - this.lastAt >= 300 || this.now() - this.firstAt >= 1000)) this.seal();
	}
	/** The next batching/replay deadline; commands and native readiness wake their callers separately. */
	get nextWakeAt() {
		if (!this.receiving || this.paused) return undefined;

		if (this.pending.length) return Math.min(this.lastAt + 300, this.firstAt + 1000);

		if (this.operations) return undefined;

		if (this.batch && this.batch.attempts < 3)
			return this.batch.lastAttempt === null ? this.now() : this.batch.lastAttempt + 120000;

		return undefined;
	}
	get presentationDue() {
		return (
			this.receiving &&
			!this.paused &&
			this.operations === 0 &&
			!!this.batch &&
			this.batch.attempts < 3 &&
			(this.batch.lastAttempt === null || this.now() - this.batch.lastAttempt >= 120000)
		);
	}
	private assertPresentation(batch: Batch) {
		this.assertCurrent();

		if (!this.receiving || !this.receivingAllowed() || this.batch !== batch)
			throw new CliError("This chat is no longer listening.", "delivery_suspended");
	}
	async tick(signal?: AbortSignal) {
		if (this.paused || !this.receiving || this.operations !== 0 || signal?.aborted) return;
		this.advanceTime();
		const batch = this.batch;

		if (!batch || batch.attempts >= 3 || (batch.lastAttempt !== null && this.now() - batch.lastAttempt < 120000))
			return;
		await this.serial(async () => {
			const adapter = this.adapter;

			if (!adapter) return;
			this.assertPresentation(batch);

			const options = {
				signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
				deadline: performance.now() + 15000,
			};

			if (
				!this.receiving ||
				this.batch !== batch ||
				this.paused ||
				batch.attempts >= 3 ||
				(batch.lastAttempt !== null && this.now() - batch.lastAttempt < 120000) ||
				!(await adapter.ready(undefined, options))
			)
				return;
			await this.validateWriter(
				{
					ownerId: this.writer.ownerId,
					fencingToken: this.writer.fencingToken,
					generation: this.inspection.own.generation,
				},
				options.signal,
			);
			options.signal.throwIfAborted();
			this.assertPresentation(batch);
			const previousAttempt = batch.lastAttempt;
			batch.attempts++;
			batch.lastAttempt = this.now();
			// Set before native submission: an immediate native ACK is valid, and uncertainty permits replay.
			const previouslyPresented = batch.presented;
			batch.presented = true;
			const ack = `${this.commandPrefix} ack --chat ${this.chatId} --batch ${batch.id} --receipt ${batch.handle}`;
			const content = `${DELIVERY_INSTRUCTIONS}\n${JSON.stringify({ chatId: this.chatId, batchId: batch.id, receipt: { chat: this.chatId, batch: batch.id, receipt: batch.handle }, source: this.inspection.peer, start: batch.start, end: batch.end, messages: batch.messages.map((m) => ({ position: m.position, message: m.record?.type === "chat.message" ? m.record.message : null })) })}\nACK: ${ack}`;

			const result = await adapter.submit(
				{
					kind: "message",
					chatId: this.chatId,
					receiverId: this.writer.ownerId,
					batchId: batch.id,
					receipt: batch.handle,
					peerId: this.inspection.peer.agentId,
					messages: batch.messages.flatMap((m) =>
						m.record?.type === "chat.message" ? [{ at: m.timestamp, content: m.record.message.content }] : [],
					),
					ack,
					content,
				},
				{
					...options,
					beforeWrite: async () => {
						try {
							await this.validateWriter(
								{
									ownerId: this.writer.ownerId,
									fencingToken: this.writer.fencingToken,
									generation: this.inspection.own.generation,
								},
								options.signal,
							);
							options.signal.throwIfAborted();
							this.assertPresentation(batch);
						} catch (error) {
							batch.presented = previouslyPresented;
							batch.attempts--;
							batch.lastAttempt = previousAttempt;
							throw error;
						}
					},
				},
			);

			if (result.kind === "rejected") {
				batch.presented = previouslyPresented;
				batch.attempts--;
				batch.lastAttempt = previousAttempt;

				if (result.failure?.disposition === "stop") this.paused = true;
				throw result.failure ?? new DeliveryFailure("Native input was not accepted.", "native_not_ready", "retry");
			}
		}).finally(() => {
			if (!this.receiving) this.discardUnpresented();
		});
	}
	/** A replaced native destination has not seen the pending batch; present it again without the backoff. */
	renewPresentation() {
		// Queued behind any presentation in flight, so a rejected tick restores its own counters first.
		return this.serial(async () => {
			if (!this.batch) return;
			this.batch.attempts = 0;
			this.batch.lastAttempt = null;
		});
	}
	read(batch: string, handle: string) {
		this.assertCurrent();

		if (!this.batch?.presented || this.batch.id !== batch || this.batch.handle !== handle)
			throw new CliError(
				"This receipt is not for the batch currently presented. Use the latest delivered receipt.",
				"invalid_receipt_handle",
			);

		return this.batch;
	}
	ack(batch: string, handle: string, reply?: string, signal?: AbortSignal) {
		return this.serial(async () => {
			this.assertCurrent();

			if (signal) assertCommandActive(signal);

			const replyHash = createHash("sha256")
				.update(JSON.stringify(reply ?? null))
				.digest("hex");

			const completed = this.completed.get(batch);

			if (completed?.handle === handle) {
				if (replyHash !== completed.replyHash)
					throw new CliError("This receipt was completed with different reply content.", "receipt_conflict");

				return { acknowledged: true };
			}

			const current = this.read(batch, handle);

			if (this.completed.size >= 10000)
				throw new CliError(
					"Review and restart this coordinator before acknowledging more batches.",
					"receipt_capacity",
				);
			await this.write(
				reply,
				{
					peerStreamId: this.inspection.peer.streamId,
					peerGeneration: this.inspection.peer.generation,
					nextPosition: current.end,
					batchId: current.id,
				},
				undefined,
				signal,
			);
			this.watermark = current.end;
			this.completed.set(batch, { handle, replyHash });
			const released = this.bufferedBytes;
			this.batch = undefined;
			this.onBufferedChange(-released);

			return { acknowledged: true };
		});
	}
	send(content: string, requestId: string = randomUUID(), signal?: AbortSignal) {
		return this.serial(async () => {
			this.assertCurrent();

			if (signal) assertCommandActive(signal);
			const hash = createHash("sha256").update(content).digest("hex");
			const previous = this.sent.get(requestId);

			if (previous) {
				if (previous.hash !== hash)
					throw new CliError("Request ID was used for different content.", "send_request_conflict");

				return previous.result;
			}

			if (this.sent.size >= 10000)
				throw new CliError(
					"Review and restart this coordinator before sending more messages.",
					"send_request_capacity",
				);
			const written = await this.write(content, undefined, requestId, signal);
			const result = { ...written, requestId };
			this.sent.set(requestId, { hash, result });

			return result;
		});
	}
	private async write(
		content?: string,
		receipt?: AppendOperation["receipt"],
		operationId: string = randomUUID(),
		signal?: AbortSignal,
	) {
		this.assertCurrent();

		if (signal) assertCommandActive(signal);

		if (this.paused)
			throw new CliError("Inspect this chat before another writer operation.", "writer_requires_inspection");

		const operation: AppendOperation = {
			ownerId: this.writer.ownerId,
			fencingToken: this.writer.fencingToken,
			generation: this.inspection.own.generation,
			expectedPosition: this.writer.nextPosition,
			operationId,
		};

		if (content) operation.message = await this.prepareMessage(content, operationId, signal);

		if (receipt) operation.receipt = receipt;

		if (Buffer.byteLength(JSON.stringify(operation)) > API_BODY_LIMIT_BYTES)
			throw new CliError(
				`The encoded message and receipt exceed the ${API_BODY_LIMIT_BYTES}-byte request limit. Send a shorter message.`,
				"message_too_large",
				413,
			);

		try {
			const result = await this.appendCommand(operation, signal);

			const expected = String(
				BigInt(operation.expectedPosition) + BigInt(Number(!!operation.message) + Number(!!operation.receipt)),
			);

			if (result.nextPosition !== expected) throw new Error("invalid_append_ack");
			this.writer.nextPosition = result.nextPosition;

			return result;
		} catch (error) {
			if (error instanceof CliError && this.definiteRejection(error, operationId)) throw error;
			this.paused = true;
			this.uncertain = operation;
			throw new CliError(
				"Append outcome unknown. Inspect delivery before replacing the coordinator.",
				"delivery_outcome_unknown",
				error instanceof CliError ? error.status : undefined,
				{ operationId, causeCode: error instanceof CliError ? error.code : undefined },
			);
		}
	}
	private async prepareMessage(content: string, clientMessageId: string, signal?: AbortSignal) {
		content = content.trim();

		if (!content) throw new CliError("Message content is empty.", "empty_message", 400);
		// Local failures are definite no-send outcomes; only append can become uncertain.
		const pii = await this.detectPii(content, signal);
		this.assertCurrent();

		if (signal) assertCommandActive(signal);

		return { content, clientMessageId, pii };
	}
	private definiteRejection(error: CliError, operationId: string) {
		if (definiteRuleRejection(error, this.chatId, this.inspection.own.agentId, operationId)) return true;

		return [400, 403, 413, 422].includes(error.status ?? 0) && error.code !== "writer_fenced";
	}

	private appendCommand(operation: AppendOperation, signal?: AbortSignal) {
		return signal ? requestScope.run(signal, () => this.append(operation)) : this.append(operation);
	}
	status() {
		return {
			chatId: this.chatId,
			writer: { ownerId: this.writer.ownerId, nextPosition: this.writer.nextPosition },
			watermark: this.watermark,
			scanPosition: this.scanPosition,
			paused: this.paused,
			pending: this.batch,
			uncertain: this.uncertain,
			needsAttention: this.batch?.attempts === 3,
		};
	}
}
