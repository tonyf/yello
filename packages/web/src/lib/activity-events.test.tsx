import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActivityData, ActivityEntry } from "./activity";
import { mergeAuthorizedChatUpdates, useActivityEvents } from "./activity-events";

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
}

const ids = Array.from({ length: 201 }, () => crypto.randomUUID());

const fetchMock = vi.fn<typeof fetch>();

const clients: QueryClient[] = [];

function preview(chatId: string, version = 1) {
	return {
		chatId,
		available: true,
		cursor: null,
		entry: {
			id: `${chatId}-${version}`,
			kind: "message",
			occurredAt: new Date(version * 1000).toISOString(),
			source: { id: chatId, kind: "chat", name: "Chat" },
			from: { id: "a", name: "A", kind: "agent", image: null },
			to: { id: "b", name: "B", kind: "agent", image: null },
			preview: `Message ${version}`,
			truncated: false,
		},
	};
}

function requested(index: number) {
	return JSON.parse(String(fetchMock.mock.calls[index][1]?.body)).chatIds as string[];
}

beforeEach(() => {
	vi.useFakeTimers();
	Source.instances = [];
	vi.stubGlobal("EventSource", Source);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock
		.mockReset()
		.mockImplementation(async (_input, init) =>
			Response.json({ data: JSON.parse(String(init?.body)).chatIds.map((id: string) => preview(id)) }),
		);
});

afterEach(() => {
	cleanup();

	for (const client of clients.splice(0)) client.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function mount() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
	clients.push(client);

	const hook = renderHook(({ viewerId, head, headUpdatedAt }) => useActivityEvents(viewerId, head, headUpdatedAt), {
		initialProps: {
			viewerId: "viewer" as string | undefined,
			head: undefined as Pick<ActivityData, "authorizedSources"> | undefined,
			headUpdatedAt: 0,
		},
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	return { ...hook, client };
}

async function advance(ms = 101) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

function hint(chatIds: string[]) {
	act(() => Source.instances.at(-1)!.emit("chat_activity", JSON.stringify({ chatIds })));
}

it("discovers conversations outside the snapshot through one authorized stream and bounded coalesced reads", async () => {
	const hook = mount();
	expect(fetchMock).not.toHaveBeenCalled();
	expect(Source.instances).toHaveLength(1);
	expect(Source.instances[0].url).toContain("/api/chats/activity/events");
	expect(Source.instances[0].options).toEqual({ withCredentials: true });
	act(() => Source.instances[0].emit("ready"));
	hint(ids.slice(0, 150));
	hint(ids.slice(100));
	await advance();
	expect(fetchMock).toHaveBeenCalledTimes(3);
	expect(fetchMock.mock.calls.every((_, i) => requested(i).length <= 100)).toBe(true);
	expect(hook.result.current.entries).toHaveLength(201);
	expect(hook.result.current.connected).toBe(true);
});

it("retains arrivals during an in-flight read and never rolls a preview back to an older message", async () => {
	let resolve!: (response: Response) => void;
	fetchMock.mockImplementationOnce(
		() =>
			new Promise((done) => {
				resolve = done;
			}),
	);
	const hook = mount();
	hint([ids[0]]);
	await advance();
	hint([ids[0]]);
	await act(async () => resolve(Response.json({ data: [preview(ids[0], 2)] })));
	await advance();
	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(hook.result.current.entries.map((e) => e.preview)).toEqual(["Message 2"]);
});

it("retries unavailable previews without discarding their last known message", async () => {
	const hook = mount();
	hint([ids[0]]);
	await advance();
	fetchMock.mockResolvedValueOnce(
		Response.json({ data: [{ chatId: ids[0], available: false, entry: null, cursor: null }] }),
	);
	hint([ids[0]]);
	await advance();
	expect(hook.result.current.entries).toHaveLength(1);
	expect(hook.result.current.isError).toBe(true);
	await advance(15_001);
	expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("repairs on reconnect and retries failed repairs without losing queued activity", async () => {
	const hook = mount();
	const invalidate = vi.spyOn(hook.client, "invalidateQueries").mockRejectedValueOnce(new Error("Offline"));
	act(() => Source.instances[0].emit("ready"));
	hint([ids[0]]);
	await advance();
	expect(fetchMock).not.toHaveBeenCalled();
	expect(hook.result.current.isError).toBe(true);
	await advance(15_001);
	expect(hook.result.current.entries).toHaveLength(1);
	expect(hook.result.current.isError).toBe(false);
	act(() => Source.instances[0].emit("error"));
	expect(hook.result.current.connected).toBe(false);
	act(() => Source.instances[0].emit("ready"));
	await advance();
	expect(invalidate).toHaveBeenCalledWith(
		{ queryKey: ["activity", "viewer", "head"] },
		{ cancelRefetch: false, throwOnError: true },
	);
	expect(hook.result.current.connected).toBe(true);
});

it("removes revoked previews and also prunes them after an authorization resync", async () => {
	const hook = mount();
	hint(ids.slice(0, 2));
	await advance();
	fetchMock.mockResolvedValueOnce(Response.json({ data: [] }));
	hint([ids[0]]);
	await advance();
	expect(hook.result.current.denied).toEqual([ids[0]]);
	expect(hook.result.current.entries.map((e) => e.source.id)).toEqual([ids[1]]);
	hook.client.setQueryData<Partial<ActivityData>>(["activity", "viewer", "head"], { authorizedSources: [] });
	act(() => Source.instances[0].emit("resync"));
	await advance();
	expect(hook.result.current.entries).toEqual([]);
	expect(hook.result.current.denied).toEqual([ids[0], ids[1]]);
});

it("stops on authorization failure and clears the previous viewer's content", async () => {
	const hook = mount();
	hint([ids[0]]);
	await advance();
	fetchMock.mockResolvedValueOnce(Response.json({ error: "Forbidden" }, { status: 403 }));
	hint([ids[0]]);
	await advance();
	expect(Source.instances[0].close).toHaveBeenCalledOnce();
	expect(hook.result.current.entries).toEqual([]);
	expect(hook.result.current.connected).toBe(false);
	await advance(300_001);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	hook.rerender({ viewerId: "other-viewer", head: undefined, headUpdatedAt: 0 });
	expect(hook.result.current.entries).toEqual([]);
	hook.rerender({ viewerId: undefined, head: undefined, headUpdatedAt: 0 });
	expect(Source.instances.at(-1)!.close).toHaveBeenCalledOnce();
});

it("closes and aborts pending reads while hidden, then repairs when visible", async () => {
	const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	let resolve!: (response: Response) => void;
	fetchMock.mockImplementationOnce(
		() =>
			new Promise((done) => {
				resolve = done;
			}),
	);
	const hook = mount();
	hint([ids[0]]);
	await advance();
	act(() => {
		visibility.mockReturnValue("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
	});
	expect(Source.instances[0].close).toHaveBeenCalledOnce();
	expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
	await act(async () => resolve(Response.json({ data: [preview(ids[0])] })));
	expect(hook.result.current.entries).toEqual([]);
	await advance(300_001);
	expect(fetchMock).toHaveBeenCalledOnce();
	act(() => {
		visibility.mockReturnValue("visible");
		document.dispatchEvent(new Event("visibilitychange"));
	});
	expect(Source.instances).toHaveLength(2);
	const invalidate = vi.spyOn(hook.client, "invalidateQueries");
	act(() => Source.instances[1].emit("ready"));
	await advance();
	expect(invalidate).toHaveBeenCalled();
});

it("drops revoked cached tails without blocking newly discovered chats or overwriting newer tail messages", () => {
	const events = [preview(ids[1]).entry as ActivityEntry];
	const tails = [preview(ids[0]).entry as ActivityEntry, preview(ids[1], 2).entry as ActivityEntry];
	expect(mergeAuthorizedChatUpdates({ authorizedSources: [] }, events, tails).map((entry) => entry.id)).toEqual([
		`${ids[1]}-1`,
		`${ids[1]}-2`,
	]);
	expect(mergeAuthorizedChatUpdates(undefined, [], tails)).toEqual([]);
});

it("applies authorization changes from an explicit refresh to cached event previews", async () => {
	const hook = mount();
	const head = { authorizedSources: [] };
	hook.rerender({ viewerId: "viewer", head, headUpdatedAt: 1 });
	hint([ids[0]]);
	await advance();
	expect(hook.result.current.entries).toHaveLength(1);
	hook.rerender({ viewerId: "viewer", head, headUpdatedAt: 2 });
	expect(hook.result.current.entries).toEqual([]);
	expect(hook.result.current.denied).toEqual([ids[0]]);
});
