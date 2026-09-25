import { classifyLifecycleFailure } from "@/lib/delivery/errors";
import { CliError } from "@/lib/json-output";
import { requestDelay, requestScope } from "@/lib/request";
import { recoveryBackoff } from "./recovery-backoff";

class CleanupFailure extends Error {}

type Destination<T> =
	| { kind: "bind"; target: T }
	| { kind: "unbound" }
	| { kind: "failed"; code: string }
	| { kind: "closed" };

export type SessionState<T, R> =
	| { phase: "unbound"; epoch: number }
	| { phase: "attaching"; epoch: number; target: T }
	| { phase: "active"; epoch: number; target: T; resource: R }
	| { phase: "retrying"; epoch: number; target: T; code: string; attempt: number; retryAt: number }
	| { phase: "draining"; epoch: number; next: Destination<T>; code?: string }
	| { phase: "failed"; epoch: number; code: string }
	| { phase: "closed"; epoch: number };

/** One owner publishes admission synchronously. I/O completions commit only into their own epoch. */
export class SessionLifecycle<T, R> {
	private current: SessionState<T, R> = { phase: "unbound", epoch: 0 };
	private pending: Promise<void> = Promise.resolve();
	private staleCompletions = 0;
	private initialization?: AbortController;
	constructor(
		private readonly effects: {
			same(a: T, b: T): boolean;
			prepare(target: T, assertCurrent: () => void): Promise<R>;
			validate(target: T): void;
			start(resource: R): void;
			stop(resource: R): Promise<void>;
		},
		private readonly retryDelay = recoveryBackoff,
	) {}

	snapshot() {
		return this.current;
	}

	diagnostics() {
		return { epoch: this.current.epoch, phase: this.current.phase, staleCompletions: this.staleCompletions };
	}

	bind(target: T) {
		const state = this.current;

		if (state.phase === "closed" || (state.phase === "draining" && state.next.kind === "closed"))
			throw new CliError("Native connection closed.", "native_connection_closed");

		if (state.phase === "draining" && state.code)
			throw new CliError("Previous delivery resources have not closed.", state.code);

		if (
			["attaching", "active", "retrying"].includes(state.phase) &&
			"target" in state &&
			this.effects.same(state.target, target)
		)
			return;
		this.drainTo({ kind: "bind", target });
	}

	private drainTo(next: Destination<T>) {
		const previous = this.current;

		if (previous.phase === "closed") return;

		if (previous.phase === "draining") {
			if (previous.next.kind !== "closed") this.current = { ...previous, next };

			return;
		}

		this.initialization?.abort();
		const epoch = previous.epoch + 1;
		this.current = { phase: "draining", epoch, next };
		// stop closes admission before returning its asynchronous cleanup promise.
		let closing: Promise<void>;

		try {
			closing = previous.phase === "active" ? this.effects.stop(previous.resource) : Promise.resolve();
		} catch (error) {
			closing = Promise.reject(error);
		}

		this.pending = Promise.allSettled([this.pending, closing]).then((results) => {
			const state = this.current;

			if (state.phase !== "draining" || state.epoch !== epoch) return;

			if (results.some((result) => result.status === "rejected")) {
				// Keep the cleanup boundary closed; failed cleanup cannot authorize another manager.
				this.current = { ...state, code: "delivery_cleanup_failed" };

				return;
			}

			const destination = state.next;

			if (destination.kind === "bind") this.attach(destination.target, epoch);
			else if (destination.kind === "failed") this.current = { phase: "failed", epoch, code: destination.code };
			else this.current = { phase: destination.kind, epoch };
		});
	}

	private attach(target: T, epoch: number) {
		this.current = { phase: "attaching", epoch, target };
		const initialization = new AbortController();
		this.initialization = initialization;

		const assertCurrent = () => {
			if (this.current.epoch !== epoch || !["attaching", "active", "retrying"].includes(this.current.phase))
				throw new CliError("Native binding changed.", "native_binding_mismatch");
			this.effects.validate(target);
		};

		// Launch after the transition returns; no external callback can reenter publication.
		this.pending = Promise.resolve()
			.then(async () => {
				assertCurrent();
				const resource = await this.prepare(target, epoch, assertCurrent, initialization.signal);

				try {
					assertCurrent();
				} catch (error) {
					try {
						await this.effects.stop(resource);
					} catch {
						throw new CleanupFailure("delivery_cleanup_failed");
					}

					throw error;
				}

				// Router and manager publish together before any native input can start.
				this.current = { phase: "active", epoch, target, resource };
				this.effects.start(resource);
			})
			.catch((error) => {
				if (error instanceof CleanupFailure) throw error;

				if (this.current.epoch === epoch) this.fail(error);
				else this.staleCompletions++;
			});
	}

	/** Preparation only reads identity state. Writer claims begin after the active transition. */
	private async prepare(target: T, epoch: number, assertCurrent: () => void, signal: AbortSignal): Promise<R> {
		let attempt = 0;

		for (;;) {
			signal.throwIfAborted();
			assertCurrent();
			this.current = { phase: "attaching", epoch, target };

			try {
				return await requestScope.run(signal, () => this.effects.prepare(target, assertCurrent));
			} catch (cause) {
				signal.throwIfAborted();
				assertCurrent();
				const failure = classifyLifecycleFailure(cause, "initialize", Date.now());

				if (failure.disposition !== "retry" || failure.evidence !== "read-only") throw cause;
				attempt++;
				const serverDelay = cause instanceof CliError ? cause.retryAfterSeconds : undefined;

				const delay = Math.max(
					this.retryDelay(attempt),
					serverDelay !== undefined && Number.isFinite(serverDelay) ? Math.max(0, serverDelay * 1000) : 0,
				);

				this.current = {
					phase: "retrying",
					epoch,
					target,
					code: failure.code,
					attempt,
					retryAt: Date.now() + delay,
				};
				await requestDelay(delay, signal);
			}
		}
	}

	/** Resolves once the released resources have closed; a later bind does not delay it. */
	reset() {
		this.drainTo({ kind: "unbound" });

		return this.pending;
	}
	fail(cause: unknown) {
		this.drainTo({ kind: "failed", code: cause instanceof CliError ? cause.code : "delivery_unavailable" });
	}
	async settled() {
		for (;;) {
			const task = this.pending;
			await task;

			if (task === this.pending) return;
		}
	}
	async close() {
		this.drainTo({ kind: "closed" });
		await this.settled();

		if (this.current.phase !== "closed")
			throw new CliError("Delivery resources have not closed.", "delivery_cleanup_failed");
	}
}
