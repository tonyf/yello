import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "./api-client";
import { useSwarmFeed } from "./swarm-board-queries";
import { useSwarmEvents } from "./swarm-events";

const swarmId = "30000000-0000-4000-8000-000000000001";

const otherId = "30000000-0000-4000-8000-000000000002";

class Source extends EventTarget {
	static instances: Source[] = [];
	close = vi.fn();
	constructor(
		readonly url: string,
		readonly options: EventSourceInit,
	) {
		super();
		Source.instances.push(this);
	}
	emit(type: string, data = "{}") {
		this.dispatchEvent(new MessageEvent(type, { data }));
	}
	change(kinds: string[], id: string | undefined = swarmId) {
		this.emit("swarm_changed", JSON.stringify({ changes: [{ swarmId: id, kinds }] }));
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	Source.instances = [];
	vi.stubGlobal("EventSource", Source);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

async function advance(ms = 101) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

async function mount() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
	});

	const calls: string[] = [];
	let failure: number | undefined;

	const hook = renderHook(
		({ viewerId, visible, active }) => {
			function useRead(name: string, queryKey: unknown[], enabled = true, meta?: Record<string, unknown>) {
				return useQuery({
					queryKey,
					enabled,
					meta,
					queryFn: async () => {
						calls.push(name);

						if (failure) throw new ApiError("denied", failure);

						return calls.length;
					},
				});
			}

			useRead("list", ["swarms", "list", "active", viewerId]);
			useRead("detail", ["swarms", "detail", swarmId, viewerId]);
			useRead("invites", ["swarm-invitations", viewerId, 1]);
			useRead("head", ["swarm-board", swarmId, viewerId, "head"], visible, { swarmLive: active });
			useRead("notifications", ["swarm-board", swarmId, viewerId, "notifications"], visible, { swarmLive: active });
			useRead("selected", ["swarm-board", swarmId, viewerId, "selected", "post"], visible);
			useRead("newest", ["swarm-board", swarmId, viewerId, "replies", "post", "newest", null], visible);
			useRead("history", ["swarm-board", swarmId, viewerId, "history", "cursor"]);
			useRead("older-replies", ["swarm-board", swarmId, viewerId, "replies", "post", "newest", "cursor"]);
			useRead("other", ["swarm-board", otherId, viewerId, "head"]);
			useRead("other-viewer", ["swarm-board", swarmId, "someone-else", "head"]);
			useSwarmEvents(viewerId);
		},
		{
			initialProps: { viewerId: "viewer", visible: true, active: true },
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		},
	);

	await advance(1);
	calls.length = 0;

	return {
		...hook,
		client,
		calls,
		fail: (status: number) => {
			failure = status;
		},
	};
}

test("one stream shares query invalidation, coalesces duplicates, and leaves historical pages and unrelated swarms alone", async () => {
	const hook = await mount();
	expect(Source.instances).toHaveLength(1);
	const source = Source.instances[0];
	expect(source.url).toContain("/api/swarm-events");
	expect(source.options.withCredentials).toBe(true);

	for (let i = 0; i < 10000; i++) source.change(["board"]);
	await advance();
	expect(hook.calls.sort()).toEqual(["head", "newest", "selected"]);
	hook.calls.length = 0;
	source.change(["notifications"]);
	await advance();
	expect(hook.calls).toEqual(["notifications"]);
	hook.calls.length = 0;
	source.change(["invitations"], undefined);
	await advance();
	expect(hook.calls).toEqual(["invites"]);
	hook.calls.length = 0;
	source.change(["swarms"]);
	await advance();
	expect(hook.calls.sort()).toEqual(["detail", "list"]);
	hook.unmount();
	expect(source.close).toHaveBeenCalledOnce();
});

test("ready, malformed hints and the slow fallback converge through REST without idle fast polling", async () => {
	const hook = await mount();
	const source = Source.instances[0];
	await advance(60_000);
	expect(hook.calls).toEqual([]);

	for (const event of ["ready", "swarm_changed"]) {
		source.emit(event, "malformed");
		await advance();
		expect(hook.calls.sort()).toEqual([
			"detail",
			"head",
			"invites",
			"list",
			"newest",
			"notifications",
			"other",
			"selected",
		]);
		hook.calls.length = 0;
	}

	await advance(5 * 60_000);
	expect(hook.calls).toHaveLength(8);
});

test("hidden tabs close the stream and defer repairs; inactive or hidden board queries do not refresh", async () => {
	const hook = await mount();
	const source = Source.instances[0];
	hook.rerender({ viewerId: "viewer", visible: false, active: false });
	source.change(["board", "notifications"]);
	await advance();
	expect(hook.calls).toEqual([]);
	const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	expect(source.close).toHaveBeenCalledOnce();
	await advance(5 * 60_000);
	expect(hook.calls).toEqual([]);
	visibility.mockReturnValue("visible");
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	await advance();
	expect(Source.instances).toHaveLength(2);
	expect(hook.calls.sort()).toEqual(["detail", "invites", "list", "other"]);
});

test("authorization errors stop automatic retries and close the stream when no authorized query remains", async () => {
	const hook = await mount();
	const source = Source.instances[0];
	hook.fail(401);
	source.emit("ready");
	await advance();
	expect(source.close).toHaveBeenCalledOnce();
	hook.calls.length = 0;
	await advance(10 * 60_000);
	expect(hook.calls).toEqual([]);
	expect(Source.instances).toHaveLength(1);
});

test("changing viewers closes the old stream and queued hints cannot refresh the previous viewer", async () => {
	const hook = await mount();
	const source = Source.instances[0];
	source.change(["board"]);
	hook.rerender({ viewerId: "next", visible: true, active: true });
	await advance(1);
	expect(source.close).toHaveBeenCalledOnce();
	expect(Source.instances).toHaveLength(2);
	hook.calls.length = 0;
	await advance();
	expect(hook.calls).toEqual([]);
});

test("an unsupported stream still repairs on the slow interval", async () => {
	vi.stubGlobal("EventSource", undefined);
	const hook = await mount();
	await advance(5 * 60_000 + 101);
	expect(hook.calls).toHaveLength(8);
	expect(Source.instances).toHaveLength(0);
});

test("live head refresh preserves loaded history, cursor order, and the reader's anchor", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
	let version = 1;

	const fetcher = vi.fn(async (input: RequestInfo | URL) => {
		const history = String(input).includes("beforeId=");

		return Response.json({
			posts: (history ? ["older"] : version === 1 ? ["head"] : ["new", "head"]).map((id) => ({
				id,
				body: id,
				replyPreview: { replies: [], hasMore: false },
			})),
			hasMore: !history,
		});
	});

	vi.stubGlobal("fetch", fetcher);

	const hook = renderHook(
		() => {
			const feed = useSwarmFeed(swarmId, "viewer", true, true);
			useSwarmEvents("viewer");

			return feed;
		},
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		},
	);

	await advance(1);
	act(() => hook.result.current.loadOlder());
	await advance(1);
	expect(hook.result.current.posts.map((post) => post.id)).toEqual(["head", "older"]);
	version = 2;
	Source.instances[0].change(["board"]);
	await advance();
	expect(fetcher).toHaveBeenCalledTimes(3);
	expect(hook.result.current.posts.map((post) => post.id)).toEqual(["head", "older"]);
	expect(hook.result.current.newPosts).toBe(true);
	expect(fetcher.mock.calls.filter(([url]) => String(url).includes("beforeId="))).toHaveLength(1);
});

test.each([200, 404])(
	"hints supersede stale reads (%i) and bursts queue one follow-up without starving the active refresh",
	async (oldStatus) => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

		const response = (body: string, status = 200) =>
			Response.json({ posts: [{ id: "post", body }], hasMore: false }, { status });

		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response("initial"));
		vi.stubGlobal("fetch", fetcher);

		const hook = renderHook(
			() => {
				const feed = useSwarmFeed(swarmId, "viewer", true, true);
				useSwarmEvents("viewer");

				return feed;
			},
			{
				wrapper: ({ children }: { children: ReactNode }) => (
					<QueryClientProvider client={client}>{children}</QueryClientProvider>
				),
			},
		);

		await advance(1);
		let finishOld!: (response: Response) => void;
		let oldSignal: AbortSignal | null | undefined;
		fetcher.mockImplementationOnce((_input, init) => {
			oldSignal = init?.signal;

			return new Promise((resolve) => {
				finishOld = resolve;
			});
		});
		void client.refetchQueries({ queryKey: ["swarm-board", swarmId, "viewer", "head"] });
		await advance(1);
		let finishRefresh!: (response: Response) => void;
		let refreshSignal: AbortSignal | null | undefined;
		fetcher.mockImplementationOnce((_input, init) => {
			refreshSignal = init?.signal;

			return new Promise((resolve) => {
				finishRefresh = resolve;
			});
		});
		Source.instances[0].change(["board"]);
		await advance();
		expect(oldSignal?.aborted).toBe(true);

		for (let i = 0; i < 10; i++) {
			Source.instances[0].change(["board"]);
			await advance();
		}

		expect(refreshSignal?.aborted).toBe(false);
		expect(fetcher).toHaveBeenCalledTimes(3);
		fetcher.mockResolvedValue(response("latest"));
		await act(async () => {
			finishOld(response("stale", oldStatus));
			finishRefresh(response("refresh"));
		});
		await advance();
		expect(fetcher).toHaveBeenCalledTimes(4);
		expect(hook.result.current.posts[0].body).toBe("latest");
	},
);

test("hints mark hidden current queries stale without fetching them, so reopening the board refreshes immediately", async () => {
	const hook = await mount();
	hook.rerender({ viewerId: "viewer", visible: false, active: true });
	Source.instances[0].change(["board"]);
	await advance();
	expect(hook.calls).toEqual([]);
	expect(hook.client.getQueryState(["swarm-board", swarmId, "viewer", "head"])?.isInvalidated).toBe(true);
	expect(hook.client.getQueryState(["swarm-board", swarmId, "viewer", "history", "cursor"])?.isInvalidated).toBe(
		false,
	);
	hook.rerender({ viewerId: "viewer", visible: true, active: true });
	await advance(1);
	expect(hook.calls.sort()).toEqual(["head", "newest", "selected"]);
});
