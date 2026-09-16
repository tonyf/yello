import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { combineActivityPages, useActivity, type ActivityData } from "./activity";

function page(id: string, nextCursor: string | null): ActivityData {
	return {
		from: "2026-01-01T00:00:00.000Z",
		to: "2026-09-15T00:00:00.000Z",
		nextCursor,
		ownedAgentIds: ["a"],
		authorizedSources: [{ id: "chat", kind: "chat" }],
		entries: [
			{
				id,
				occurredAt: "2026-01-01T00:00:00.000Z",
				kind: "message",
				source: { id: "chat", kind: "chat", name: "Chat" },
				from: { id: "a", name: "A", kind: "agent", image: null },
				to: { id: "b", name: "B", kind: "agent", image: null },
				preview: id,
				truncated: false,
			},
		],
		coverage: { limitedSources: 0, unavailableSources: 0, sourceLimitReached: false, omittedEntries: false },
		attention: { requests: [], hasMore: false },
	};
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("fetches successive cursors, refreshes only the head for live reads, and resets history on pull refresh", async () => {
	let head = page("newest", "cursor-one");

	const fetch = vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			"http://localhost",
		);

		expect(url.searchParams.has("window")).toBe(false);
		const cursor = url.searchParams.get("cursor");

		return Response.json(
			cursor === "cursor-one" ? page("older", "cursor-two") : cursor === "cursor-two" ? page("oldest", null) : head,
		);
	});

	vi.stubGlobal("fetch", fetch);
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	const hook = renderHook(() => useActivity("viewer"), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	await waitFor(() => expect(hook.result.current.data?.entries).toHaveLength(1));
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.data?.entries).toHaveLength(2));
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.hasMore).toBe(false));
	expect(hook.result.current.data?.entries.map((entry) => entry.id).sort()).toEqual(["newest", "older", "oldest"]);
	head = page("arrived", "new-cursor");
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["activity", "viewer", "head"] });
	});
	expect(fetch).toHaveBeenCalledTimes(4);
	await waitFor(() => expect(hook.result.current.data?.entries).toHaveLength(4));
	await act(async () => {
		await hook.result.current.refresh();
	});
	await waitFor(() => expect(hook.result.current.data?.entries.map((entry) => entry.id)).toEqual(["arrived"]));
	expect(hook.result.current.refreshVersion).toBe(1);
	expect(hook.result.current.hasMore).toBe(true);
	client.clear();
});

it("retains the failed page cursor for retry", async () => {
	let fail = true;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(
				typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
				"http://localhost",
			);

			if (!url.searchParams.has("cursor")) return Response.json(page("newest", "retry-me"));
			expect(url.searchParams.get("cursor")).toBe("retry-me");

			return fail
				? Response.json({ error: "Retry this page" }, { status: 400 })
				: Response.json(page("older", null));
		}),
	);
	const client = new QueryClient();

	const hook = renderHook(() => useActivity("viewer"), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	await waitFor(() => expect(hook.result.current.data).toBeDefined());
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.olderError).toBeTruthy());
	expect(hook.result.current.data?.entries).toHaveLength(1);
	fail = false;
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.data?.entries).toHaveLength(2));
	expect(hook.result.current.hasMore).toBe(false);
	client.clear();
});

it("removes cached history when the newest authorization snapshot revokes its source", () => {
	const head = { ...page("head", null), authorizedSources: [] };
	expect(combineActivityPages(head, page("anchor", "cursor"), [page("older", null)])?.entries).toEqual([]);
});

it("recovers expired Live history through a fresh head, retrying head failures without replaying the bad cursor", async () => {
	vi.useFakeTimers();
	let headReads = 0;
	let failRecovery = true;
	const cursors: (string | null)[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input), "http://localhost");
			expect(url.pathname).toBe("/api/activity/chats/history");
			const cursor = url.searchParams.get("cursor");
			cursors.push(cursor);

			if (cursor === "first-cursor") return Response.json(page("old-page", "expired-cursor"));

			if (cursor === "expired-cursor")
				return Response.json({ code: "invalid_activity_cursor", error: "Expired" }, { status: 400 });

			if (cursor === "fresh-cursor") return Response.json(page("fresh-history", null));
			headReads++;

			if (headReads === 1) return Response.json(page("original", "first-cursor"));

			return failRecovery
				? Response.json({ error: "Offline" }, { status: 503 })
				: Response.json(page("fresh-head", "fresh-cursor"));
		}),
	);
	const client = new QueryClient();

	const hook = renderHook(() => useActivity("viewer", true), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	await act(() => vi.advanceTimersByTimeAsync(1));
	act(() => hook.result.current.loadOlder());
	await act(() => vi.advanceTimersByTimeAsync(1));
	expect(hook.result.current.data?.entries).toHaveLength(2);
	act(() => hook.result.current.loadOlder());
	await act(() => vi.advanceTimersByTimeAsync(2_000));
	expect(hook.result.current.isError).toBe(true);
	expect(hook.result.current.data?.entries).toHaveLength(2);
	failRecovery = false;
	await act(() => vi.advanceTimersByTimeAsync(15_000));
	expect(hook.result.current.isError).toBe(false);
	expect(hook.result.current.olderError).toBeNull();
	expect(hook.result.current.data?.entries.map((entry) => entry.id)).toEqual(["fresh-head"]);
	expect(hook.result.current.refreshVersion).toBe(1);
	act(() => hook.result.current.loadOlder());
	await act(() => vi.advanceTimersByTimeAsync(1));
	expect(hook.result.current.data?.entries.map((entry) => entry.id).sort()).toEqual(["fresh-head", "fresh-history"]);
	expect(cursors.filter((cursor) => cursor === "expired-cursor")).toHaveLength(1);
	const reads = cursors.length;
	await act(() => vi.advanceTimersByTimeAsync(60_000));
	expect(cursors).toHaveLength(reads);
	hook.unmount();
	client.clear();
});
