export type OperationKind = "initialize" | "check" | "read" | "present" | "send" | "ack";

export type ChildFailure = { code: string; retryAt?: number; ownerContext?: string };

export type LifecycleFault = {
	code: string;
	scope: "session" | "chat" | "operation";
	disposition: "stop" | "retire" | "review" | "retry" | "ignore";
	evidence: "read-only" | "definite-rejection" | "may-have-committed";
	retryAt?: number;
};

export interface LifecycleClock {
	now(): number;
	wallNow?(): number;
	schedule(at: number, wake: () => void): () => void;
}

export const systemClock: LifecycleClock = {
	now: () => performance.now(),
	wallNow: () => Date.now(),
	schedule(at, wake) {
		const timer = setTimeout(wake, Math.max(0, at - performance.now()));

		return () => clearTimeout(timer);
	},
};

export function clockDelay(clock: LifecycleClock, ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) {
			resolve();

			return;
		}

		const done = () => {
			cancel();
			signal.removeEventListener("abort", done);
			resolve();
		};

		const cancel = clock.schedule(clock.now() + ms, done);
		signal.addEventListener("abort", done, { once: true });
	});
}

export function clockDeadline(clock: LifecycleClock, ms: number) {
	const controller = new AbortController();

	const cancel = clock.schedule(clock.now() + ms, () =>
		controller.abort(new DOMException("Deadline exceeded", "TimeoutError")),
	);

	return { signal: controller.signal, cancel };
}

/** Tracks admissions before their first await, including commands waiting for initialization. */
export class OperationLedger {
	private readonly pending = new Map<string, Set<Promise<void>>>();
	has(key: string) {
		return this.pending.has(key);
	}
	admit(key: string) {
		const completion = Promise.withResolvers<void>();
		const entries = this.pending.get(key) ?? new Set<Promise<void>>();
		entries.add(completion.promise);
		this.pending.set(key, entries);

		return () => {
			entries.delete(completion.promise);

			if (!entries.size) this.pending.delete(key);
			completion.resolve();
		};
	}
	async drain(key?: string) {
		await Promise.all(
			key === undefined
				? [...this.pending.values()].flatMap((entries) => [...entries])
				: [...(this.pending.get(key) ?? [])],
		);
	}
}
