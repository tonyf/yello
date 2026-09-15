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
