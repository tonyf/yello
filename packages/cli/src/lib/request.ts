import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { CliError } from "@/lib/json-output";
import { withYelloTracing } from "@/lib/telemetry";

/** Carries an operation deadline through SDK callbacks without changing global fetch. */
export const requestScope = new AsyncLocalStorage<AbortSignal>();

export function assertRequestActive() {
	requestScope.getStore()?.throwIfAborted();
}

export function requestDelay(milliseconds: number, signal = requestScope.getStore()) {
	return delay(milliseconds, undefined, { signal });
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export function withRequestTimeout(
	fetchFn: typeof globalThis.fetch,
	timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): typeof globalThis.fetch {
	const fetchWithTimeout = async (input: RequestInfo | URL, init?: RequestInit) => {
		const requestSignal = input instanceof Request ? input.signal : undefined;
		const timeoutSignal = AbortSignal.timeout(timeoutMs);

		const signals = [requestSignal, init?.signal, timeoutSignal, requestScope.getStore()].filter(
			(signal): signal is AbortSignal => signal !== undefined,
		);

		try {
			assertRequestActive();

			return await fetchFn(input, { ...init, signal: AbortSignal.any(signals) });
		} catch (error) {
			if (timeoutSignal.aborted && !requestSignal?.aborted && !init?.signal?.aborted) {
				throw new CliError("The request timed out before the server responded.", "request_timeout");
			}

			throw error;
		}
	};

	return Object.assign(fetchWithTimeout, { preconnect: fetchFn.preconnect });
}

export function requestWithTimeout(
	input: RequestInfo | URL,
	init?: RequestInit,
	serverUrl?: string,
): Promise<Response> {
	const fetchFn = serverUrl ? withYelloTracing(globalThis.fetch, serverUrl) : globalThis.fetch;

	return withRequestTimeout(fetchFn)(input, init);
}
