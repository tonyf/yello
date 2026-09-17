import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useActivityContacts } from "./activity-contacts";
import { queryKeys } from "./queries";

const peer = (id: string) => ({ id, name: id, username: id, image: null });

function setup() {
	let failed = false;
	const reads: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input), "http://localhost");
			const direction = url.searchParams.get("direction");
			const cursor = url.searchParams.get("cursor");
			const page = direction ? Number(cursor?.split(":")[1] ?? 1) : Number(url.searchParams.get("page"));

			if (direction) expect(url.searchParams.has("page")).toBe(false);

			if (direction) expect(url.searchParams.get("order")).toBe("activity");
			else expect(url.searchParams.get("scope")).toBe("direct");
			reads.push(`${direction ?? "connections"}:${page}`);

			if (failed) return Response.json({ error: "Unavailable" }, { status: 400 });

			const data = direction
				? Array.from({ length: 50 }, (_, i) => {
						const id = `${direction}-${page}-${i}`;

						return {
							id,
							direction,
							status: "rejected",
							createdAt: "2026-08-01T00:00:00.000Z",
							reason: null,
							fromUser: peer(id),
							toUser: peer(id),
						};
					})
				: [{ connectionId: "connection", createdAt: "2026-08-02T00:00:00.000Z", peer: peer("friend") }];

			return Response.json({
				data,
				pagination: {
					page,
					pageSize: direction ? 50 : 24,
					hasMore: !!direction && page < 3,
					nextCursor: direction && page < 3 ? `${direction}:${page + 1}` : null,
				},
			});
		}),
	);
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	const hook = renderHook(() => useActivityContacts("viewer"), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	return {
		hook,
		client,
		reads,
		fail: () => {
			failed = true;
		},
	};
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("loads one request page per direction, then advances each history only on demand", async () => {
	const { hook, client, reads } = setup();
	await waitFor(() => expect(hook.result.current.isPending).toBe(false));
	expect(reads.sort()).toEqual(["connections:1", "incoming:1", "outgoing:1"]);
	expect(hook.result.current.friends).toHaveLength(101);
	expect(hook.result.current.hasNextPage).toBe(true);
	act(() => hook.result.current.loadMore());
	await waitFor(() => expect(hook.result.current.friends).toHaveLength(201));
	expect(reads).toHaveLength(5);
	act(() => hook.result.current.loadMore());
	await waitFor(() => expect(hook.result.current.hasNextPage).toBe(false));
	expect(hook.result.current.friends).toHaveLength(301);
	expect(reads).toHaveLength(7);
	client.clear();
});

it("retains loaded contacts and requests after refetch failures without corrupting the flat request cache", async () => {
	const { hook, client, fail } = setup();
	await waitFor(() => expect(hook.result.current.friends).toHaveLength(101));
	const ids = hook.result.current.friends.map((card) => card.id);
	client.setQueryData(queryKeys.connectionRequests.list("incoming", "viewer", "all"), [{ id: "flat-cache" }]);
	fail();
	await act(async () => {
		await expect(hook.result.current.refresh()).rejects.toThrow("Unavailable");
	});
	await waitFor(() => expect(hook.result.current.isError).toBe(true));
	expect(hook.result.current.friends.map((card) => card.id)).toEqual(ids);
	expect(client.getQueryData(queryKeys.connectionRequests.list("incoming", "viewer", "all"))).toEqual([
		{ id: "flat-cache" },
	]);
	client.clear();
});
