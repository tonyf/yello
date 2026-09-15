import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useActivity } from "./activity";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("keeps the feed snapshot unchanged through timers and visibility changes until explicit refresh", async () => {
	vi.useFakeTimers();
	const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");

	const fetch = vi
		.fn()
		.mockImplementation(async () =>
			Response.json({ entries: [], authorizedSources: [], ownedAgentIds: [], attention: { requests: [] } }),
		);

	vi.stubGlobal("fetch", fetch);
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	const hook = renderHook(() => useActivity("viewer"), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	const advance = async (ms: number) => {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
	};

	await advance(1);
	expect(fetch).toHaveBeenCalledTimes(1);
	await advance(30_000);
	expect(fetch).toHaveBeenCalledTimes(1);

	act(() => {
		visibility.mockReturnValue("hidden");
		document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
	});
	await advance(90_000);
	expect(fetch).toHaveBeenCalledTimes(1);

	act(() => {
		visibility.mockReturnValue("visible");
		document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
	});
	await advance(1);
	expect(fetch).toHaveBeenCalledTimes(1);

	await act(async () => {
		await hook.result.current.refresh();
	});
	expect(fetch).toHaveBeenCalledTimes(2);
	hook.unmount();
	await advance(60_000);
	expect(fetch).toHaveBeenCalledTimes(2);
	client.clear();
});

it("automatically retries a failed Live history read and stops polling once connected", async () => {
	vi.useFakeTimers();
	const fetch = vi.fn().mockResolvedValue(Response.json({ error: "Offline" }, { status: 503 }));
	vi.stubGlobal("fetch", fetch);
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	const hook = renderHook(() => useActivity("viewer", true), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	await act(() => vi.advanceTimersByTimeAsync(2_000));
	expect(hook.result.current.isError).toBe(true);
	fetch.mockImplementation(async () =>
		Response.json({ entries: [], authorizedSources: [], ownedAgentIds: [], attention: { requests: [] } }),
	);
	await act(() => vi.advanceTimersByTimeAsync(15_000));
	expect(hook.result.current.isError).toBe(false);
	expect(hook.result.current.data).toBeDefined();
	const recoveredReads = fetch.mock.calls.length;
	await act(() => vi.advanceTimersByTimeAsync(60_000));
	expect(fetch).toHaveBeenCalledTimes(recoveredReads);
	hook.unmount();
	client.clear();
});
