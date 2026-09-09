import { createHash, randomUUID } from "node:crypto";
import type { AppendOperation, Direction, PositionedRecord, Receipt } from "@yellobook/server/directional-protocol";
import { CliError } from "@/lib/json-output";
import { DELIVERY_INSTRUCTIONS } from "./envelope";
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
	lastAttempt: number;
};
export type Writer = { ownerId: string; fencingToken: string; nextPosition: string };
/** One instance per chat. All correctness state is disposable memory. */
export class DeliveryCoordinator {
	private queue = Promise.resolve();
	private pending: PositionedRecord[] = [];
	private bytes = 0;
	private firstAt = 0;
	private lastAt = 0;
	private scanPosition: string;
	private watermark: string;
	batch?: Batch;
	uncertain?: AppendOperation;
	paused = false;
	private completed?: { batch: string; handle: string };
	constructor(
		readonly chatId: string,
		readonly inspection: Inspection,
		private writer: Writer,
		private readonly append: (input: AppendOperation) => Promise<{ nextPosition: string }>,
		private readonly adapter: NativeAdapter,
		private readonly commandPrefix: string,
		private readonly now = Date.now,
		private readonly assertCurrent: () => void = () => {},
	) {
		this.watermark = inspection.receipt?.nextPosition ?? "0";
		this.scanPosition = this.watermark;
	}
	get nextReadPosition() {
		return this.scanPosition;
	}
	get blocked() {
		return this.paused || !!this.batch;
	}
	private serial<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.queue.then(operation);
		this.queue = result.then(
			() => {},
			() => {},
		);
		return result;
	}
	accept(entry: PositionedRecord): boolean {
		if (this.blocked) return false;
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
			lastAttempt: 0,
		};
		this.pending = [];
		this.bytes = 0;
	}
	async tick() {
		if (this.paused) return;
		if (this.pending.length && (this.now() - this.lastAt >= 300 || this.now() - this.firstAt >= 1000)) this.seal();
		const batch = this.batch;
		if (!batch || batch.attempts >= 3 || (batch.attempts && this.now() - batch.lastAttempt < 120000)) return;
		await this.serial(async () => {
			this.assertCurrent();
			if (this.batch !== batch || this.paused || !(await this.adapter.ready())) return;
			this.assertCurrent();
			batch.attempts++;
			batch.lastAttempt = this.now();
			// Set before native submission: an immediate native ACK is valid, and uncertainty permits replay.
			batch.presented = true;
			const content = `${DELIVERY_INSTRUCTIONS}\n${JSON.stringify({ chatId: this.chatId, batchId: batch.id, source: this.inspection.peer, start: batch.start, end: batch.end, messages: batch.messages.map((m) => ({ position: m.position, message: m.record?.type === "chat.message" ? m.record.message : null })) })}\nACK: ${this.commandPrefix} ack --chat ${this.chatId} --batch ${batch.id} --receipt ${batch.handle}`;
			await this.adapter.submit({
				kind: "message",
				chatId: this.chatId,
				receiverId: this.writer.ownerId,
				batchId: batch.id,
				content,
			});
		});
	}
	read(batch: string, handle: string) {
		this.assertCurrent();
		if (!this.batch?.presented || this.batch.id !== batch || this.batch.handle !== handle)
			throw new Error("invalid_receipt_handle");
		return this.batch;
	}
	ack(batch: string, handle: string, reply?: string) {
		return this.serial(async () => {
			if (this.completed?.batch === batch && this.completed.handle === handle && !reply)
				return { acknowledged: true };
			const current = this.read(batch, handle);
			await this.write(reply, {
				peerStreamId: this.inspection.peer.streamId,
				peerGeneration: this.inspection.peer.generation,
				nextPosition: current.end,
				batchId: current.id,
			});
			this.watermark = current.end;
			this.completed = { batch, handle };
			this.batch = undefined;
			return { acknowledged: true };
		});
	}
	send(content: string) {
		return this.serial(() => this.write(content));
	}
	private async write(content?: string, receipt?: AppendOperation["receipt"]) {
		this.assertCurrent();
		if (this.paused) throw new Error("writer_requires_inspection");
		const operation: AppendOperation = {
			ownerId: this.writer.ownerId,
			fencingToken: this.writer.fencingToken,
			generation: this.inspection.own.generation,
			expectedPosition: this.writer.nextPosition,
			operationId: randomUUID(),
			...(content ? { message: { content, clientMessageId: randomUUID() } } : {}),
			...(receipt ? { receipt } : {}),
		};
		try {
			const result = await this.append(operation);
			const expected = String(
				BigInt(operation.expectedPosition) + BigInt(Number(!!operation.message) + Number(!!operation.receipt)),
			);
			if (result.nextPosition !== expected) throw new Error("invalid_append_ack");
			this.writer.nextPosition = result.nextPosition;
			return result;
		} catch (error) {
			if (error instanceof CliError && [400, 403, 422].includes(error.status ?? 0) && error.code !== "writer_fenced")
				throw error;
			this.paused = true;
			this.uncertain = operation;
			throw error;
		}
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
