import { describe, expect, test } from "bun:test";
import { withAgentAuthRequestTimeout } from "@/lib/runtime";

function abortAwareFetch(signals: AbortSignal[]): typeof globalThis.fetch {
	return ((_input: RequestInfo | URL, init?: RequestInit) => {
		const signal = init?.signal;

		if (!signal) return Promise.reject(new Error("missing signal"));
		signals.push(signal);

		return new Promise<Response>((_resolve, reject) => {
			const rejectForAbort = () => reject(signal.reason);

			if (signal.aborted) rejectForAbort();
			else signal.addEventListener("abort", rejectForAbort, { once: true });
		});
	}) as typeof globalThis.fetch;
}

describe("Agent Auth request timeout", () => {
	test("combines Request and init signals", async () => {
		const observed: AbortSignal[] = [];
		const fetchWithTimeout = withAgentAuthRequestTimeout(abortAwareFetch(observed), 1_000);
		const requestController = new AbortController();
		const initController = new AbortController();

		const pending = fetchWithTimeout(new Request("https://example.test", { signal: requestController.signal }), {
			signal: initController.signal,
		});

		requestController.abort(new Error("request cancelled"));
		await expect(pending).rejects.toThrow("request cancelled");

		const secondRequestController = new AbortController();
		const secondInitController = new AbortController();

		const secondPending = fetchWithTimeout(
			new Request("https://example.test", { signal: secondRequestController.signal }),
			{ signal: secondInitController.signal },
		);

		secondInitController.abort(new Error("init cancelled"));
		await expect(secondPending).rejects.toThrow("init cancelled");

		expect(observed).toHaveLength(2);
		expect(observed[0]?.aborted).toBe(true);
		expect(observed[1]?.aborted).toBe(true);
	});

	test("aborts otherwise stalled requests at the configured deadline", async () => {
		const observed: AbortSignal[] = [];
		const fetchWithTimeout = withAgentAuthRequestTimeout(abortAwareFetch(observed), 10);

		await expect(fetchWithTimeout("https://example.test")).rejects.toMatchObject({ code: "request_timeout" });
		expect(observed).toHaveLength(1);
		expect(observed[0]?.aborted).toBe(true);
	});
});
