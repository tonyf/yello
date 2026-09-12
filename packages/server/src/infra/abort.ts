/** Stop waiting even when an SDK or database promise does not honor cancellation. */
export async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
	const aborted = Promise.withResolvers<never>();
	const abort = () => aborted.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });

	if (signal.aborted) abort();

	try {
		return await Promise.race([operation, aborted.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

/** The caller owns the deadline; nested work receives one cancellation signal. */
export async function withDeadline<T>(
	milliseconds: number,
	parent: AbortSignal,
	operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	parent.throwIfAborted();
	const lifetime = new AbortController();
	const signal = AbortSignal.any([parent, lifetime.signal]);
	const timer = setTimeout(() => lifetime.abort(new DOMException("Deadline exceeded", "TimeoutError")), milliseconds);

	try {
		return await abortable(operation(signal), signal);
	} finally {
		clearTimeout(timer);
		lifetime.abort();
	}
}
