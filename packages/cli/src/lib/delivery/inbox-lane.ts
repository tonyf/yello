import { createHash, randomUUID } from "node:crypto";
import type { InboxEntry } from "@yellobook/server/events";
import type { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { EVENT_INSTRUCTIONS } from "./envelope";
import { DeliveryFailure } from "./errors";
import { clockDeadline, type LifecycleClock } from "./lifecycle-types";
import type { NativeAdapter } from "./offer";
import { WakeSignal } from "./wake-signal";
import type { QueueOutcome } from "./work-pool";

export type InboxApi = Pick<YelloApi, "inspectInbox" | "claimInbox" | "checkInbox" | "ackInbox" | "inboxStream">;

export type InboxBatch = {
	id: string;
	handle: string;
	start: string;
	end: string;
	entries: InboxEntry[];
	presented: boolean;
	attempts: number;
	lastAttempt: number | null;
};

export type InboxLaneOptions = {
	api: InboxApi;
	adapter: NativeAdapter;
	commandPrefix: string;
	contextKey: string;
	clock: LifecycleClock;
	/** Runs a presentation on the queue chat presentations share, so native input is never interleaved. */
	present(run: () => Promise<void>): Promise<QueueOutcome>;
	/** Native input is ready and the session has not paused delivery. */
	presentable(): boolean;
	assertCurrent(): void;
	readSliceMs?: number;
	sweepMs?: number;
};

type Owner = { ownerId: string; fencingToken: string; generation: string };

type Collected = { entries: InboxEntry[]; end: string; bytes: number };

const MAX_EVENTS = 20;

const MAX_BATCH_BYTES = 65536;

const RETRY_MS = 120000;

/**
 * Delivers the agent's event inbox into this session. One session owns an inbox at a time: a lane
 * claims it when it is unowned or last owned by this session's context, and otherwise waits for an
 * explicit `yello events claim`. Correctness state is disposable memory; the server keeps the cursor.
 */
export class InboxLane {
	private readonly wake = new WakeSignal();
	private readonly ownerId = randomUUID();
	private readonly seen = new Set<string>();
	private owner?: Owner;
	private position = "0";
	private state: "unsubscribed" | "owned_elsewhere" | "listening" | "failed" = "unsubscribed";
	private lastError?: string;
	private nextAt = 0;
	private failures = 0;
	private presenting = false;
	batch?: InboxBatch;

	constructor(private readonly options: InboxLaneOptions) {}

	activity() {
		this.nextAt = 0;
		this.wake.wake();
	}

	/** A replaced native destination has not seen the pending batch; present it again without the backoff. */
	renewPresentation() {
		if (this.batch) {
			this.batch.attempts = 0;
			this.batch.lastAttempt = null;
		}

		this.activity();
	}

	async run(signal: AbortSignal) {
		while (!signal.aborted) {
			try {
				await this.step(signal);
				this.failures = 0;
				this.lastError = undefined;
			} catch (error) {
				if (signal.aborted) return;
				this.failures++;
				this.lastError = error instanceof CliError ? error.code : "inbox_unavailable";

				if (
					error instanceof CliError &&
					["generation_mismatch", "cursor_beyond_tail", "inbox_fenced"].includes(error.code)
				)
					this.detach();

				this.nextAt = this.options.clock.now() + Math.min(60000, 1000 * 2 ** Math.min(this.failures, 6));
			}

			await this.wake.wait(this.options.clock, this.nextAt, signal);
		}
	}

	private async step(signal: AbortSignal) {
		const { clock } = this.options;
		this.nextAt = clock.now() + (this.options.sweepMs ?? 30000);

		if (!this.owner) await this.attach(false);

		if (!this.owner || !this.options.presentable()) return;

		if (!this.batch) await this.readSlice(signal);

		if (this.batch && !this.batch.entries.length) await this.acknowledge(this.batch);
		else if (this.batch) this.schedulePresentation();
	}

	private detach() {
		this.owner = undefined;
		this.batch = undefined;
	}

	private async attach(takeover: boolean) {
		this.options.assertCurrent();
		let inbox: Awaited<ReturnType<InboxApi["inspectInbox"]>>;

		try {
			inbox = await this.options.api.inspectInbox();
		} catch (error) {
			if (error instanceof CliError && error.code === "inbox_not_found") {
				this.state = "unsubscribed";

				return;
			}

			throw error;
		}

		const previous = inbox.owner;

		if (!takeover && previous && previous.context !== this.options.contextKey) {
			this.state = "owned_elsewhere";

			return;
		}

		const claimed = await this.options.api.claimInbox({
			ownerId: this.ownerId,
			context: this.options.contextKey,
			expectedOwnerId: previous?.ownerId ?? null,
		});

		this.owner = { ownerId: claimed.ownerId, fencingToken: claimed.fencingToken, generation: claimed.generation };
		// A rotation between inspecting and claiming restarts positions, and the server reset the cursor with it.
		this.position = claimed.generation === inbox.generation ? inbox.ackPosition : "0";
		this.batch = undefined;
		this.state = "listening";
	}

	/** Explicit takeover from another session. */
	async claim() {
		await this.attach(true);
		this.activity();

		return this.status();
	}

	private async readSlice(signal: AbortSignal) {
		const owner = this.owner;

		if (!owner) return;
		const { entries, end } = await this.collect(owner, signal);

		if (end === this.position) return;

		this.batch = {
			id: createHash("sha256")
				.update(JSON.stringify([owner.generation, this.position, end]))
				.digest("hex"),
			handle: randomUUID(),
			start: this.position,
			end,
			entries,
			presented: false,
			attempts: 0,
			lastAttempt: null,
		};
	}

	/** Read one bounded slice. A burst settles 300 ms after its latest event or 1 s after its first. */
	private async collect(owner: Owner, signal: AbortSignal) {
		const { clock } = this.options;
		const slice = clockDeadline(clock, this.options.readSliceMs ?? 5000);
		const settle = new AbortController();
		const collected: Collected = { entries: [], end: this.position, bytes: 0 };
		let firstAt = 0;
		let cancelSettle = () => {};

		try {
			for await (const entry of this.options.api.inboxStream(
				{ generation: owner.generation, position: this.position },
				AbortSignal.any([signal, slice.signal, settle.signal]),
			)) {
				this.options.assertCurrent();

				if (!this.accept(collected, entry)) break;

				firstAt ||= clock.now();
				cancelSettle();
				cancelSettle = clock.schedule(Math.min(clock.now() + 300, firstAt + 1000), () => settle.abort());
			}
		} catch (error) {
			// An idle slice or a settled burst ends the read; anything else is a failure.
			if (signal.aborted || !(slice.signal.aborted || settle.signal.aborted)) throw error;
		} finally {
			slice.cancel();
			cancelSettle();
		}

		return collected;
	}

	/** Takes the entry unless it would overflow the batch, and reports whether the batch has room for more. */
	private accept(collected: Collected, entry: InboxEntry) {
		const size = Buffer.byteLength(JSON.stringify(entry.record.event));

		if (collected.entries.length && collected.bytes + size > MAX_BATCH_BYTES) return false;
		collected.end = String(BigInt(entry.position) + 1n);

		// A repeated delivery ID is an append retried after a lost acknowledgment.
		const id = entry.record.deliveryId;

		if (!this.seen.has(id) && !collected.entries.some(({ record }) => record.deliveryId === id)) {
			collected.entries.push(entry);
			collected.bytes += size;
		}

		return collected.entries.length < MAX_EVENTS && collected.bytes < MAX_BATCH_BYTES;
	}

	private schedulePresentation() {
		const batch = this.batch;
		const now = this.options.clock.now();

		if (!batch || this.presenting || batch.attempts >= 3) return;

		if (batch.lastAttempt !== null && now - batch.lastAttempt < RETRY_MS) {
			this.nextAt = Math.min(this.nextAt, batch.lastAttempt + RETRY_MS);

			return;
		}

		this.presenting = true;
		void this.options
			.present(() => this.present(batch))
			.catch((error) => {
				this.lastError = error instanceof CliError ? error.code : "presentation_failed";
			})
			.finally(() => {
				this.presenting = false;
				this.wake.wake();
			});
	}

	private async present(batch: InboxBatch) {
		const owner = this.owner;

		if (!owner || this.batch !== batch || !this.options.presentable()) return;

		const options = {
			signal: AbortSignal.timeout(15000),
			deadline: performance.now() + 15000,
		};

		if (!(await this.options.adapter.ready(undefined, options))) return;

		const check = async () => {
			this.options.assertCurrent();
			await this.options.api.checkInbox(
				{ ownerId: owner.ownerId, fencingToken: owner.fencingToken },
				options.signal,
			);

			if (this.batch !== batch) throw new CliError("The event batch changed.", "delivery_suspended");
		};

		await check();
		const previousAttempt = batch.lastAttempt;
		batch.attempts++;
		batch.lastAttempt = this.options.clock.now();
		// Set before native submission: an immediate native ACK is valid, and uncertainty permits replay.
		batch.presented = true;
		const ack = `${this.options.commandPrefix} ack --inbox --batch ${batch.id} --receipt ${batch.handle}`;

		const events = batch.entries.map(({ position, timestamp, record }) => ({
			position,
			at: record.event.occurredAt ?? timestamp,
			deliveryId: record.deliveryId,
			subscriptionId: record.subscriptionId,
			instruction: record.instruction,
			event: record.event,
		}));

		const restore = () => {
			batch.attempts--;
			batch.lastAttempt = previousAttempt;
			batch.presented = batch.attempts > 0;
		};

		const result = await this.options.adapter.submit(
			{
				kind: "event",
				receiverId: owner.ownerId,
				batchId: batch.id,
				receipt: batch.handle,
				events: events.map(({ at, event, subscriptionId }) => ({
					at,
					type: event.type,
					key: event.key,
					subscriptionId,
					payload: JSON.stringify(event.payload),
				})),
				ack,
				content: `${EVENT_INSTRUCTIONS}\n${JSON.stringify({ inbox: true, batchId: batch.id, events })}\nACK: ${ack}`,
			},
			{
				...options,
				beforeWrite: async () => {
					try {
						await check();
					} catch (error) {
						restore();
						throw error;
					}
				},
			},
		);

		if (result.kind === "rejected") {
			restore();
			throw result.failure ?? new DeliveryFailure("Native input was not accepted.", "native_not_ready", "retry");
		}
	}

	read(batch: string, handle: string) {
		this.options.assertCurrent();

		if (!this.batch?.presented || this.batch.id !== batch || this.batch.handle !== handle)
			throw new CliError(
				"This receipt is not for the event batch currently presented. Use the latest delivered receipt.",
				"invalid_receipt_handle",
			);

		return this.batch;
	}

	async ack(batch: string, handle: string) {
		await this.acknowledge(this.read(batch, handle));

		return { acknowledged: true };
	}

	private async acknowledge(batch: InboxBatch) {
		const owner = this.owner;

		if (!owner) throw new CliError("This session no longer owns the event inbox.", "inbox_fenced");

		await this.options.api.ackInbox({
			ownerId: owner.ownerId,
			fencingToken: owner.fencingToken,
			generation: owner.generation,
			nextPosition: batch.end,
		});

		for (const entry of batch.entries) this.seen.add(entry.record.deliveryId);

		// Duplicates only arrive shortly after the original; the oldest IDs can go.
		for (const id of this.seen) {
			if (this.seen.size <= 10000) break;
			this.seen.delete(id);
		}

		if (this.batch === batch) this.batch = undefined;
		this.position = batch.end;
		this.activity();
	}

	status() {
		return {
			state: this.state,
			generation: this.owner?.generation ?? null,
			position: this.position,
			pending: this.batch
				? {
						id: this.batch.id,
						start: this.batch.start,
						end: this.batch.end,
						events: this.batch.entries.length,
						attempts: this.batch.attempts,
					}
				: null,
			needsAttention: this.batch?.attempts === 3,
			lastError: this.lastError ?? null,
		};
	}
}
