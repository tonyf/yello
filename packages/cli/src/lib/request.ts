import { CliError } from "@/lib/json-output";

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Add a per-request deadline without discarding cancellation supplied by the
 * caller. Deadline failures use one stable CLI error code across transports.
 */
export function withRequestTimeout(
	fetchFn: typeof globalThis.fetch,
	timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): typeof globalThis.fetch {
	const fetchWithTimeout = async (input: RequestInfo | URL, init?: RequestInit) => {
		const requestSignal = input instanceof Request ? input.signal : undefined;
		const initSignal = init?.signal;
		const timeoutSignal = AbortSignal.timeout(timeoutMs);
		const signals = [requestSignal, initSignal, timeoutSignal].filter(
			(signal): signal is AbortSignal => signal != null,
		);
		try {
			return await fetchFn(input, { ...init, signal: AbortSignal.any(signals) });
		} catch (error) {
			if (timeoutSignal.aborted && !requestSignal?.aborted && !initSignal?.aborted) {
				throw new CliError("The request timed out before the server responded.", "request_timeout");
			}
			throw error;
		}
	};
	return Object.assign(fetchWithTimeout, { preconnect: fetchFn.preconnect });
}

/** Make a deadline-bound request through the current global fetch transport. */
export function requestWithTimeout(
	input: RequestInfo | URL,
	init?: RequestInit,
	timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<Response> {
	return withRequestTimeout(globalThis.fetch, timeoutMs)(input, init);
}
