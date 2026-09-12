import { CliError } from "@/lib/json-output";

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
	| { phase: "legacy"; epoch: number; target: T }
	| { phase: "draining"; epoch: number; next: Destination<T>; code?: string }
	| { phase: "failed"; epoch: number; code: string }
	| { phase: "closed"; epoch: number };

/** One owner publishes admission synchronously. I/O completions commit only into their own epoch. */
export class SessionLifecycle<T, R> {
	private current: SessionState<T, R> = { phase: "unbound", epoch: 0 };
	private pending: Promise<void> = Promise.resolve();
	private staleCompletions = 0;
	constructor(
		private readonly effects: {
			same(a: T, b: T): boolean;
			legacy(target: T): boolean;
			prepare(target: T, assertCurrent: () => void): Promise<R>;
			validate(target: T): void;
			start(resource: R): void;
			stop(resource: R): Promise<void>;
		},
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
			(state.phase === "attaching" || state.phase === "active" || state.phase === "legacy") &&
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

		const assertCurrent = () => {
			if (this.current.epoch !== epoch || !["attaching", "active"].includes(this.current.phase))
				throw new CliError("Native binding changed.", "native_binding_mismatch");
			this.effects.validate(target);
		};

		// Launch after the transition returns; no external callback can reenter publication.
		this.pending = Promise.resolve()
			.then(async () => {
				assertCurrent();

				if (this.effects.legacy(target)) {
					this.current = { phase: "legacy", epoch, target };

					return;
				}

				const resource = await this.effects.prepare(target, assertCurrent);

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

	reset() {
		this.drainTo({ kind: "unbound" });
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
