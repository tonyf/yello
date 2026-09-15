import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useActivityEvents } from "./activity-events";

class Source extends EventTarget {
	static instances: Source[] = [];
	close = vi.fn();
	constructor() {
		super();
		Source.instances.push(this);
	}
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
	Source.instances = [];
});

it("coalesces hints, retains hints during reads, and scopes connections to the viewer", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("EventSource", Source);
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	const client = new QueryClient();
	let finish = () => {};

	const invalidate = vi
		.spyOn(client, "invalidateQueries")
		.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		)
		.mockResolvedValue();

	const hook = renderHook(({ viewer }) => useActivityEvents(viewer), {
		initialProps: { viewer: "one" },
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	const first = Source.instances[0];
	act(() => {
		first.dispatchEvent(new Event("ready"));
		first.dispatchEvent(new Event("chat_activity"));
	});
	expect(hook.result.current).toBe(true);
	await act(() => vi.advanceTimersByTimeAsync(10_000));
	expect(invalidate).toHaveBeenCalledTimes(1);
	act(() => first.dispatchEvent(new Event("chat_activity")));
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(invalidate).toHaveBeenCalledTimes(1);
	await act(async () => finish());
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(invalidate).toHaveBeenCalledTimes(2);
	expect(invalidate).toHaveBeenLastCalledWith({ queryKey: ["activity", "one", "head"] }, { cancelRefetch: false });
	hook.rerender({ viewer: "two" });
	expect(first.close).toHaveBeenCalledOnce();
	expect(hook.result.current).toBe(false);
	act(() => first.dispatchEvent(new Event("ready")));
	expect(hook.result.current).toBe(false);
	act(() => Source.instances[1].dispatchEvent(new Event("ready")));
	expect(hook.result.current).toBe(true);
	act(() => Source.instances[1].dispatchEvent(new Event("error")));
	expect(hook.result.current).toBe(false);
	hook.unmount();
	await act(() => vi.advanceTimersByTimeAsync(30_000));
	expect(invalidate).toHaveBeenCalledTimes(2);
	expect(Source.instances[1].close).toHaveBeenCalledOnce();
	client.clear();
});

it("defers hidden hints until visible", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("EventSource", Source);
	const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
	const client = new QueryClient();
	const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
	renderHook(() => useActivityEvents("one"), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
	act(() => Source.instances[0].dispatchEvent(new Event("chat_activity")));
	await act(() => vi.advanceTimersByTimeAsync(30_000));
	expect(invalidate).not.toHaveBeenCalled();
	act(() => {
		visibility.mockReturnValue("visible");
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(invalidate).toHaveBeenCalledOnce();
	client.clear();
});
