import type { StreamClient } from "./client";
import {
	ENGINE_OPERATION_BUDGET_MS,
	MAX_OFFERS,
	REOFFER_MS,
	RETRY_BASE_MS,
	RETRY_EXPONENT_MAX,
	RETRY_FACTOR,
	RETRY_JITTER_MIN,
	RETRY_JITTER_SPAN,
	RETRY_MAX_MS,
	TICK_IDLE_MS,
} from "./constants";
import { DeliveryFailure, type Disposition, FAILURE_DISPOSITIONS } from "./errors";
import { runAttempt } from "./ingest";
import type { Journal } from "./journal";
import { type NativeAdapter, type NativeCallOptions, present } from "./offer";
import type { Fences } from "./types";

export type EngineOptions = {
	journal: Journal;
	receiverId: string;
	fences: Fences & { owner: string };
	client: StreamClient;
	connect(options: NativeCallOptions, disconnected: (failure: DeliveryFailure) => void): Promise<NativeAdapter | null>;
	signal: AbortSignal;
	verify?: () => void;
	supervise?: () => boolean;
	closeAdapter?: boolean;
};

/** Each task owns its pending I/O. Route refresh replaces the shared snapshot, never a captured fence. */
export class ReceiverEngine {
	private readonly lifetime = new AbortController();
	private readonly ingestStop = new AbortController();
	private readonly pushStop = new AbortController();
	private ingestion?: AbortController;
	private fences: Fences & { owner: string };
	private adapter?: NativeAdapter;
	private generation?: string;
	private disconnected?: DeliveryFailure;
	private cleanupFailure?: DeliveryFailure;
	private terminal?: { failure: DeliveryFailure; fences: Fences };

	constructor(private readonly options: EngineOptions) {
		this.fences = { ...options.fences };
	}

	async run() {
		const cancel = () => {
			this.lifetime.abort();
			this.ingestStop.abort();
			this.pushStop.abort();
		};
		this.options.signal.addEventListener("abort", cancel, { once: true });
		if (this.options.signal.aborted) cancel();
		try {
			this.refresh();
			const tasks = [this.ingest(), this.push(), this.supervise()];
			try {
				await Promise.all(tasks);
			} finally {
				cancel();
				await Promise.allSettled(tasks);
			}
			return this.terminal;
		} finally {
			cancel();
			this.options.signal.removeEventListener("abort", cancel);
			await this.disconnect();
		}
	}

	private refresh() {
		const { journal, receiverId, verify, supervise } = this.options;
		verify?.();
		const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
		let state: ReturnType<Journal["ownerState"]>;
		try {
			state = journal.ownerState(receiverId, this.fences, deadline);
		} catch (error) {
			if (!(error instanceof DeliveryFailure) || error.code !== "routes_changed") throw error;
			const receiver = journal.receiver(receiverId, deadline);
			this.fences = { ...this.fences, routeRevision: receiver.route_revision };
			this.ingestion?.abort();
			state = journal.ownerState(receiverId, this.fences, deadline);
		}
		// A live lock alone cannot keep an obsolete or disabled assignment running.
		if (!state.receiver.enabled || state.assignment.preference !== "auto" || supervise?.() === false) {
			this.lifetime.abort();
			this.ingestStop.abort();
			this.pushStop.abort();
		}
	}

	private async supervise() {
		try {
			while (!this.lifetime.signal.aborted) {
				await wait(TICK_IDLE_MS, this.lifetime.signal);
				if (!this.lifetime.signal.aborted) this.refresh();
			}
		} catch (error) {
			if (
				!(error instanceof DeliveryFailure) ||
				!["owner_stale", "binding_changed", "receiver_not_found", "channel_unbound"].includes(error.code)
			)
				throw error;
		} finally {
			// Supervision must cancel a blocked adapter before waiting for presentation settlement.
			this.lifetime.abort();
			this.ingestStop.abort();
			this.pushStop.abort();
		}
	}

	private async ingest() {
		const { journal, receiverId, client } = this.options;
		let nextAttemptAt = 0;
		let failures = 0;
		let attemptRouteRevision = this.fences.routeRevision;
		while (!this.ingestStop.signal.aborted) {
			if (attemptRouteRevision !== this.fences.routeRevision) {
				attemptRouteRevision = this.fences.routeRevision;
				nextAttemptAt = 0;
				failures = 0;
			}
			if (performance.now() < nextAttemptAt) {
				await wait(Math.min(TICK_IDLE_MS, nextAttemptAt - performance.now()), this.ingestStop.signal);
				continue;
			}
			const captured = this.fences;
			this.ingestion = new AbortController();
			const signal = AbortSignal.any([this.ingestStop.signal, this.ingestion.signal]);
			const outcome = await runAttempt(journal, client, receiverId, captured, {
				deadline: Infinity,
				journalDeadline: () => performance.now() + ENGINE_OPERATION_BUDGET_MS,
				signal,
			});
			if (outcome.kind !== "failure" || signal.aborted) continue;
			if (outcome.recorded) failures = 0;
			if (!this.failed(outcome.failure, "ingest", captured)) continue;
			if (outcome.failure.disposition === "stop") {
				this.pushStop.abort();
				this.lifetime.abort();
				return;
			}
			nextAttemptAt = performance.now() + retryDelay(outcome.failure, failures++);
		}
	}

	private async push() {
		const { journal, receiverId } = this.options;
		const initial = journal.receiver(receiverId, performance.now() + ENGINE_OPERATION_BUDGET_MS);
		// A stopped push path stays stopped for this endpoint epoch, including a worker restart.
		const previous = initial.failure;
		const dispositions: Readonly<Record<string, Disposition>> = FAILURE_DISPOSITIONS;
		const stopped =
			previous?.subsystem === "push" &&
			previous.endpointEpoch === this.fences.endpointEpoch &&
			previous.code !== "receipt_overdue" &&
			dispositions[previous.code] !== "retry";
		if (stopped) return;

		let nextAttemptAt = 0;
		let failures = 0;
		while (!this.pushStop.signal.aborted) {
			await wait(Math.min(TICK_IDLE_MS, Math.max(0, nextAttemptAt - performance.now())), this.pushStop.signal);
			if (this.pushStop.signal.aborted) return;
			if (performance.now() < nextAttemptAt) continue;

			const failure = await this.pushAttempt(this.fences);
			if (!failure) {
				failures = 0;
				nextAttemptAt = performance.now() + TICK_IDLE_MS;
				continue;
			}
			if (failure.disposition === "stop") return;
			nextAttemptAt = performance.now() + retryDelay(failure, failures++);
		}
	}

	private async pushAttempt(captured: Fences) {
		if (this.cleanupFailure) {
			if (!(await this.disconnect()))
				return new DeliveryFailure("Disconnect cleanup is busy.", "journal_busy", "retry", TICK_IDLE_MS);
			const failure = this.cleanupFailure;
			this.cleanupFailure = undefined;
			return failure;
		}
		let failure: DeliveryFailure;
		try {
			if (!this.adapter) await this.connect(captured);
			if (this.disconnected) throw this.disconnected;
			await this.offer(captured);
			return undefined;
		} catch (error) {
			if (this.pushStop.signal.aborted) return undefined;
			failure =
				error instanceof DeliveryFailure
					? error
					: new DeliveryFailure("Push task failed.", "internal_error", "stop");
		}
		switch (failure.code) {
			case "delivery_unsupported":
				this.terminal = { failure, fences: { ...captured, connectionGeneration: this.generation } };
				this.lifetime.abort();
				this.ingestStop.abort();
				return failure;
			// A reply owns the head temporarily without revoking the native connection.
			case "reply_in_progress":
				return new DeliveryFailure(failure.message, failure.code, "retry", TICK_IDLE_MS);
			case "routes_changed":
				this.refresh();
				return new DeliveryFailure(failure.message, failure.code, "retry", 0);
		}
		this.failed(failure, "push", captured);
		// Overload rejects only this offer. It does not revoke a verified connection.
		if (failure.code !== "-32001" && !(await this.disconnect())) {
			this.cleanupFailure = failure;
			return new DeliveryFailure("Disconnect cleanup is busy.", "journal_busy", "retry", TICK_IDLE_MS);
		}
		return failure;
	}

	private async connect(captured: Fences) {
		const { journal, receiverId, client, connect, verify } = this.options;
		const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
		const options = { signal: this.pushStop.signal, deadline };
		let generation: string | undefined;
		this.adapter =
			(await connect(options, (failure) => {
				if (generation && this.generation !== generation) return;
				this.disconnected = failure;
				if (!generation) return;
				try {
					if (generation)
						journal.deactivate(
							receiverId,
							generation,
							this.fences.owner,
							performance.now() + ENGINE_OPERATION_BUDGET_MS,
						);
				} catch {
					/* The push task retries fenced cleanup if the journal is temporarily busy. */
				}
			})) ?? undefined;
		if (!this.adapter) return;
		this.pushStop.signal.throwIfAborted();
		verify?.();
		const connection = journal.connect(receiverId, captured, this.adapter.via, Date.now(), deadline);
		if (!connection) throw new DeliveryFailure("Push connection was not created.", "owner_stale", "stop");
		generation = connection.generation;
		this.generation = generation;
		const receiver = journal.receiver(receiverId, deadline);
		const { hello } = await client.handshake(journal.checkpoints(receiverId, deadline), options);
		// A native connection is never verified by another identity's stream handshake.
		if (hello.identityId !== receiver.identity_id || hello.runtimeId !== receiver.runtime_id)
			throw new DeliveryFailure("Push handshake identifies another receiver.", "stream_contract_violation", "stop");
	}

	private async offer(captured: Fences) {
		const { journal, receiverId, verify } = this.options;
		if (!this.adapter || !this.generation) return;
		const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
		const fences = { ...captured, connectionGeneration: this.generation };
		const { receiver, connection } = journal.ownerState(receiverId, fences, deadline);
		const now = Date.now();
		const probeDue =
			connection &&
			connection.verified_at === null &&
			connection.probe_offers < MAX_OFFERS &&
			(!connection.probe || now - connection.probe.at >= REOFFER_MS);
		const result = await present(journal, receiverId, {
			kind: probeDue ? "probe" : "message",
			receiver,
			adapter: this.adapter,
			fences,
			deadline,
			signal: this.pushStop.signal,
			beforeReserve: verify,
		});
		// Failed settlement fences suppress every later status write for this presentation.
		if (result?.result?.kind === "rejected" && result.result.failure) throw result.result.failure;
	}

	private failed(failure: DeliveryFailure, subsystem: "ingest" | "push", captured: Fences) {
		if (failure.code === "routes_changed") {
			this.refresh();
			return false;
		}
		try {
			this.options.verify?.();
			this.options.journal.failure(
				this.options.receiverId,
				captured,
				{
					code: failure.code,
					message: failure.message,
					subsystem,
					endpointEpoch: captured.endpointEpoch,
					at: Date.now(),
					...(failure.chatId ? { chatId: failure.chatId } : {}),
				},
				failure.disposition === "stop",
				performance.now() + ENGINE_OPERATION_BUDGET_MS,
			);
			return true;
		} catch {
			// No diagnostic may escape the assignment, route, binding or owner that observed it.
			return false;
		}
	}

	private async disconnect() {
		const adapter = this.adapter;
		this.adapter = undefined;
		if (this.options.closeAdapter !== false) await adapter?.close();
		try {
			if (this.generation)
				this.options.journal.deactivate(
					this.options.receiverId,
					this.generation,
					this.fences.owner,
					performance.now() + ENGINE_OPERATION_BUDGET_MS,
				);
		} catch (error) {
			if (!(error instanceof DeliveryFailure) || error.code !== "journal_busy") throw error;
			return false;
		}
		this.generation = undefined;
		this.disconnected = undefined;
		return true;
	}
}

/** Abort-aware cadence shared by the engine and channel eligibility tasks. */
export function wait(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish, { once: true });
		if (signal.aborted) finish();
	});
}

/** Both independent retry schedules use the same bounded jitter. */
export function retryDelay(failure: DeliveryFailure, failures: number) {
	return (
		failure.retryAfterMs ??
		Math.min(
			RETRY_MAX_MS,
			RETRY_BASE_MS *
				RETRY_FACTOR ** Math.min(failures, RETRY_EXPONENT_MAX) *
				(RETRY_JITTER_MIN + Math.random() * RETRY_JITTER_SPAN),
		)
	);
}
