import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useSwarmFeed } from "./swarm-board-queries";

afterEach(() => vi.unstubAllGlobals());

const post = (id: string, body = id) => ({
	id,
	body,
	parentId: null,
	replyPreview: { replies: [{ id: "reply", body }], hasMore: false },
});

function setup(fetcher: () => Promise<Response>) {
	vi.stubGlobal("fetch", vi.fn(fetcher));
	const client = new QueryClient();

	const hook = renderHook(() => useSwarmFeed("group", "viewer", false, true), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	return { ...hook, client };
}

test("keeps history retry available after the initial cursor request fails", async () => {
	let attempts = 0;

	const hook = setup(async () => {
		attempts++;

		if (attempts === 2 || attempts === 3) return Response.json({ message: "Unavailable" }, { status: 503 });

		return Response.json({ posts: [post(attempts === 1 ? "head" : "older")], hasMore: attempts === 1 });
	});

	await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.olderError).toBeTruthy(), { timeout: 4000 });
	expect(hook.result.current.hasOlder).toBe(true);
	expect(hook.result.current.loadingOlder).toBe(false);
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.posts.map((row) => row.id)).toEqual(["head", "older"]));
	expect(hook.result.current.hasOlder).toBe(false);
	hook.unmount();
	hook.client.clear();
});

test("explicit refresh reloads history even when the head cursor is unchanged", async () => {
	let calls = 0;

	const hook = setup(async () => {
		calls++;
		const isHead = calls === 1 || calls === 3;

		return Response.json({
			posts: [post(isHead ? "head" : "older", calls === 4 ? "Updated preview" : "Original")],
			hasMore: isHead,
		});
	});

	await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.posts).toHaveLength(2));
	act(() => hook.result.current.refresh());
	await waitFor(() => expect(calls).toBe(3));
	act(() => hook.result.current.loadOlder());
	await waitFor(() => expect(hook.result.current.posts[1]?.replyPreview?.replies[0]?.body).toBe("Updated preview"));
	expect(calls).toBe(4);
	hook.unmount();
	hook.client.clear();
});
