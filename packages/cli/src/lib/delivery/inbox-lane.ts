import { createHash, randomUUID } from "node:crypto";
import type { InboxEntry } from "@yellobook/server/events";
import type { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { EVENT_INSTRUCTIONS } from "./envelope";
import { classifyLifecycleFailure, DeliveryFailure } from "./errors";
import { clockDeadline, type LifecycleClock } from "./lifecycle-types";
import type { NativeAdapter } from "./offer";
import { WakeSignal } from "./wake-signal";
import type { QueueOutcome } from "./work-pool";

export type InboxApi = Pick<
	YelloApi,
	"inspectInbox" | "claimInbox" | "checkInbox" | "releaseInbox" | "ackInbox" | "inboxStream"
>;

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
	/** Stop the surrounding session when native input or its identity is no longer usable. */
	fatal?(error: Error): void;
	readSliceMs?: number;
	sweepMs?: number;
};

type Owner = { ownerId: string; fencingToken: string; generation: string };

type Collected = { entries: InboxEntry[]; end: string; bytes: number };

const MAX_EVENTS = 20;

const MAX_BATCH_BYTES = 65536;

const RETRY_MS = 120000;

/** Well inside the server's 90 s claim lease. */
const HEARTBEAT_MS = 30000;

const FENCED = ["inbox_fenced", "ownership_changed"];

const backoff = (failures: number) => Math.min(60000, 1000 * 2 ** Math.min(failures, 6));

/**
 * Delivers the agent's event inbox into this session. One session owns an inbox at a time: a lane claims it
 * when it is unowned, last owned by this session's context, or its owner's lease lapsed, and renews the
 * lease with a heartbeat while it runs. `yello events claim` takes it over at once. Correctness state is
 * disposable memory; the server keeps the cursor.
 */
export class InboxLane {
	private readonly wake = new WakeSignal();
	private readonly ownerId = randomUUID();
	private readonly seen = new Set<string>();
	private readonly completed = new Map<string, string>();
	private acknowledgments: Promise<void> = Promise.resolve();
	private closed = false;
	private lifetime?: AbortSignal;
	private owner?: Owner;
	private position = "0";
	private state: "unsubscribed" | "owned_elsewhere" | "listening" | "failed" = "unsubscribed";
	private lastError?: string;
	private nextAt = 0;
	private failures = 0;
	private presenting = false;
	private presentFailures = 0;
	private presentRetryAt = 0;
	private lastHeartbeat = 0;
	private takeover?: ReturnType<typeof Promise.withResolvers<void>>;
	private readAbort?: AbortController;
	batch?: InboxBatch;

	constructor(private readonly options: InboxLaneOptions) {}

	activity() {
		this.nextAt = 0;
		this.wake.wake();
	}

	/** A replaced native destination has not seen the pending batch; present it again without the backoff. */
	renewPresentation() {
		// An in-flight presentation restores its own counters; resetting them underneath it would uncap retries.
		if (this.batch && !this.presenting) {
			this.batch.attempts = 0;
			this.batch.lastAttempt = null;
		}

		this.presentRetryAt = 0;
		this.activity();
	}

	get listening() {
		return this.state === "listening";
	}

	async run(signal: AbortSignal) {
		this.lifetime = signal;

		try {
			while (!signal.aborted && !this.closed) {
				try {
					await this.step(signal);
					this.failures = 0;
				} catch (error) {
					if (signal.aborted || !this.retryFailure(error)) break;
				}

				if (!signal.aborted && !this.closed) await this.wake.wait(this.options.clock, this.nextAt, signal);
			}
		} finally {
			await this.release();
		}
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Loop exception boundary records retryable failures after terminal classification.
	private retryFailure(error: unknown) {
		if (error instanceof Error && this.suspendAuthority(error)) return true;

		if (this.stopOnFailure(error)) return false;
		this.failures++;
		this.fail(error instanceof CliError ? error.code : "inbox_unavailable");
		this.nextAt = this.options.clock.now() + backoff(this.failures);

		return true;
	}

	/** Inbox permission is independent of chat and native identity; retry after a later grant. */
	private suspendAuthority(error: Error) {
		if (
			!(
				error instanceof CliError &&
				error.status === 403 &&
				["http_403", "event_authority_unavailable"].includes(error.code)
			)
		)
			return false;
		const owner = this.owner;

		this.detach();
		this.state = "unsubscribed";
		this.lastError = error.code;
		this.failures = 0;
		this.nextAt = this.options.clock.now() + (this.options.sweepMs ?? 30000);
		this.readAbort?.abort();

		// Revocation may deny release too; the exact claim's bounded lease remains the fallback.
		if (owner)
			void this.options.api
				.releaseInbox({ ownerId: owner.ownerId, fencingToken: owner.fencingToken })
				.catch(() => {});

		return true;
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Central transport exception boundary classifies native failures.
	private stopOnFailure(error: unknown) {
		if (!(error instanceof Error)) return false;

		if (classifyLifecycleFailure(error, "present", this.options.clock.now()).disposition !== "stop") return false;
		this.state = "failed";
		this.lastError = error instanceof CliError ? error.code : "presentation_failed";
		this.closed = true;
		this.options.fatal?.(error);
		this.readAbort?.abort();
		this.wake.wake();

		return true;
	}

	private assertActive() {
		this.options.assertCurrent();

		if (this.closed || this.lifetime?.aborted) throw new CliError("Session delivery closed.", "delivery_suspended");
	}

	/** Records a failure; losing ownership detaches, so the lane stops presenting and claims again later. */
	private fail(code: string) {
		this.lastError = code;

		if (FENCED.includes(code)) {
			this.detach();
			this.state = "owned_elsewhere";
		} else if (code === "generation_mismatch" || code === "cursor_beyond_tail") this.detach();
	}

	private async step(signal: AbortSignal) {
		const { clock } = this.options;
		this.nextAt = clock.now() + (this.options.sweepMs ?? 30000);
		await this.serveTakeover();

		if (!this.owner) await this.attach(false);

		const owner = this.owner;

		if (!owner) return;

		if (clock.now() - this.lastHeartbeat >= HEARTBEAT_MS) {
			await this.options.api.checkInbox({ ownerId: owner.ownerId, fencingToken: owner.fencingToken });
			this.lastHeartbeat = clock.now();
		}

		if (!this.options.presentable()) return;

		if (!this.batch) await this.readSlice(signal);

		if (this.batch && !this.batch.entries.length) await this.acknowledge(this.batch);
		else if (this.batch) this.schedulePresentation();
	}

	/** An explicit claim runs between steps, never under an in-flight read. */
	private async serveTakeover() {
		const takeover = this.takeover;

		if (!takeover) return;
		this.takeover = undefined;

		try {
			this.detach();
			await this.attach(true);
			takeover.resolve();
		} catch (error) {
			takeover.reject(error);
			throw error;
		}
	}

	private detach() {
		this.owner = undefined;
		this.batch = undefined;
		this.lastHeartbeat = 0;
	}

	private async attach(takeover: boolean) {
		this.assertActive();
		let inbox: Awaited<ReturnType<InboxApi["inspectInbox"]>>;

		try {
			inbox = await this.options.api.inspectInbox();
		} catch (error) {
			if (!(error instanceof CliError && error.code === "inbox_not_found")) throw error;
			this.state = "unsubscribed";

			if (takeover) throw error;

			return;
		}

		const previous = inbox.owner;
		this.assertActive();
		// Only a takeover or this context's own earlier claim names the current owner; otherwise the server
		// grants the claim when the inbox is unowned or the owner's lease lapsed.
		const resume = takeover || previous?.context === this.options.contextKey;
		let claimed: Awaited<ReturnType<InboxApi["claimInbox"]>>;

		try {
			claimed = await this.options.api.claimInbox({
				ownerId: this.ownerId,
				context: this.options.contextKey,
				expectedOwnerId: resume ? (previous?.ownerId ?? null) : null,
			});
		} catch (error) {
			if (!(error instanceof CliError && error.code === "ownership_changed")) throw error;
			this.state = "owned_elsewhere";

			if (takeover) throw error;

			return;
		}

		await this.guardClaim(claimed);
		this.owner = { ownerId: claimed.ownerId, fencingToken: claimed.fencingToken, generation: claimed.generation };
		this.lastHeartbeat = this.options.clock.now();
		// The claim's atomic cursor includes ACKs or generation changes after the advisory inspection.
		this.position = claimed.ackPosition;
		this.batch = undefined;
		this.state = "listening";
	}

	private async guardClaim(claimed: Owner) {
		try {
			this.assertActive();
		} catch (error) {
			// A late claim still belongs to this lane; release its exact token, falling back to lease expiry on failure.
			await this.options.api
				.releaseInbox({ ownerId: claimed.ownerId, fencingToken: claimed.fencingToken })
				.catch(() => {});
			throw error;
		}
	}

	/** Explicit takeover from another session, served by the loop between steps. */
	async claim() {
		this.assertActive();
		this.takeover ??= Promise.withResolvers();
		const { promise } = this.takeover;
		this.readAbort?.abort();
		this.activity();
		await promise;

		return this.status();
	}

	/** Hands the inbox back on a clean close, so the next session claims it without waiting out the lease. */
	async release() {
		this.closed = true;
		this.readAbort?.abort();
		this.takeover?.reject(new CliError("Session delivery closed.", "delivery_suspended"));
		this.takeover = undefined;
		this.wake.wake();
		const owner = this.owner;

		if (!owner) return;
		this.detach();
		await this.options.api.releaseInbox({ ownerId: owner.ownerId, fencingToken: owner.fencingToken }).catch(() => {});
	}

	private async readSlice(signal: AbortSignal) {
		const owner = this.owner;

		if (!owner) return;
		const { entries, end } = await this.collect(owner, signal);

		if (this.owner !== owner || end === this.position) return;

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
		const interrupt = (this.readAbort = new AbortController());
		const collected: Collected = { entries: [], end: this.position, bytes: 0 };
		let firstAt = 0;
		let cancelSettle = () => {};

		try {
			for await (const entry of this.options.api.inboxStream(
				{ generation: owner.generation, position: this.position },
				AbortSignal.any([signal, slice.signal, settle.signal, interrupt.signal]),
			)) {
				this.options.assertCurrent();

				if (!this.accept(collected, entry)) break;

				firstAt ||= clock.now();
				cancelSettle();
				cancelSettle = clock.schedule(Math.min(clock.now() + 300, firstAt + 1000), () => settle.abort());
			}
		} catch (error) {
			// An idle slice, a settled burst, or a claim ends the read; anything else is a failure.
			if (signal.aborted || !(slice.signal.aborted || settle.signal.aborted || interrupt.signal.aborted))
				throw error;
		} finally {
			this.readAbort = undefined;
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

		const retryAt = Math.max(this.presentRetryAt, batch.lastAttempt === null ? 0 : batch.lastAttempt + RETRY_MS);

		if (now < retryAt) {
			this.nextAt = Math.min(this.nextAt, retryAt);

			return;
		}

		this.presenting = true;
		let presented = false;
		let suspended = false;

		void this.options
			.present(async () => {
				presented = await this.present(batch);
			})
			.catch((error) => {
				if (error instanceof Error && this.suspendAuthority(error)) {
					suspended = true;

					return;
				}

				if (!this.stopOnFailure(error)) this.fail(error instanceof CliError ? error.code : "presentation_failed");
			})
			.finally(() => {
				this.presenting = false;

				if (suspended) return;

				if (presented) {
					this.presentFailures = 0;
					this.lastError = undefined;
				} else if (!this.closed) {
					// Not ready, rejected, or fenced: wait before trying again rather than spinning.
					this.presentFailures++;
					this.presentRetryAt = this.options.clock.now() + backoff(this.presentFailures);
					this.lastError ??= "native_not_ready";
				}

				this.wake.wake();
			});
	}

	/** Resolves whether the batch reached native input; throws when it definitely did not. */
	private async present(batch: InboxBatch) {
		const owner = this.owner;

		if (!owner || this.batch !== batch || !this.options.presentable()) return false;

		const options = {
			signal: AbortSignal.timeout(15000),
			deadline: performance.now() + 15000,
		};

		if (!(await this.options.adapter.ready(undefined, options))) return false;

		const check = async () => {
			this.assertActive();
			await this.options.api.checkInbox(
				{ ownerId: owner.ownerId, fencingToken: owner.fencingToken },
				options.signal,
			);

			this.lastHeartbeat = this.options.clock.now();
			this.assertActive();

			if (this.batch !== batch || this.owner !== owner || !this.options.presentable())
				throw new CliError("Event delivery paused or its batch changed.", "delivery_suspended");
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

		let restored = false;

		const restore = () => {
			if (restored) return;
			restored = true;
			batch.attempts = Math.max(0, batch.attempts - 1);
			batch.lastAttempt = previousAttempt;
			batch.presented = batch.attempts > 0;
		};

		const result = await this.options.adapter.submit(
			{
				kind: "event",
				receiverId: owner.ownerId,
				batchId: batch.id,
				receipt: batch.handle,
				events: events.map(({ at, event, subscriptionId, instruction }) => ({
					at,
					type: event.type,
					key: event.key,
					subscriptionId,
					instruction,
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

		return true;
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

	ack(batch: string, handle: string) {
		const run = this.acknowledgments.then(() => this.acknowledgeReceipt(batch, handle));
		this.acknowledgments = run.then(
			() => {},
			() => {},
		);

		return run;
	}

	private async acknowledgeReceipt(batch: string, handle: string) {
		this.assertActive();

		if (this.completed.get(batch) === handle) return { acknowledged: true };

		if (this.completed.size >= 10000)
			throw new CliError("Restart this coordinator before acknowledging more event batches.", "receipt_capacity");

		try {
			await this.acknowledge(this.read(batch, handle));
			this.completed.set(batch, handle);
		} catch (error) {
			if (error instanceof CliError && !this.suspendAuthority(error) && FENCED.includes(error.code))
				this.fail(error.code);
			throw error;
		}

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

		// A takeover or close during the ACK must not resurrect the previous local batch or cursor.
		if (this.owner !== owner || this.batch !== batch) return;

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
			needsAttention: this.state === "failed" || this.batch?.attempts === 3,
			lastError: this.lastError ?? null,
		};
	}
}
