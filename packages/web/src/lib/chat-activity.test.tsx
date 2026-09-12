import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
	decodeConversationCursor,
	encodeConversationCursor,
	newDirectionalLayout,
} from "@yellobook/server/directional-protocol";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useChatActivity } from "./chat-activity";
import { advanceChatLastSeen, getChatLastSeen, useChatLastSeen } from "./chat-last-seen";
import { cursorHasUnread } from "./chat-stream";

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

const fetchMock = vi.fn<typeof fetch>();

const a = crypto.randomUUID(),
	b = crypto.randomUUID();

const ids = [crypto.randomUUID(), crypto.randomUUID()];

const layouts = new Map<string, ReturnType<typeof newDirectionalLayout>>(
	ids.map((id) => [id, newDirectionalLayout(id, a, b)]),
);

let snapshots: Map<string, string | null>;

function cursor(chatId: string, positions = ["1", "1"], tail?: string) {
	let layout = layouts.get(chatId);

	if (!layout) {
		layout = newDirectionalLayout(chatId, a, b);
		layouts.set(chatId, layout);
	}

	return encodeConversationCursor({
		v: 2,
		chatId,
		fromAgentId: null,
		directions: layout.directions.map((d, i) => ({ ...d, position: positions[i], tail: tail ?? positions[i] })),
	});
}

function response(init?: RequestInit) {
	const requested: string[] = JSON.parse(String(init?.body)).chatIds;

	return Response.json({
		data: requested.filter((id) => snapshots.has(id)).map((chatId) => ({ chatId, cursor: snapshots.get(chatId) })),
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
	});
	Source.instances = [];
	snapshots = new Map(ids.map((id) => [id, cursor(id)]));
	vi.stubGlobal("EventSource", Source);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockReset().mockImplementation(async (_input, init) => response(init));
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

async function advance(ms = 101) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

async function mount(chatIds = ids) {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

	function wrapper({ children }: { children: ReactNode }) {
		return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
	}

	const hook = renderHook(
		({ viewerId, chats }) => {
			const activity = useChatActivity(
				viewerId,
				chats.map((id) => ({ id })),
			);

			const seen = useChatLastSeen(viewerId, ids[1]);

			return { activity, unread: activity[ids[1]] !== undefined && cursorHasUnread(activity[ids[1]], seen) };
		},
		{ wrapper, initialProps: { viewerId: "viewer", chats: chatIds } },
	);

	await advance();

	return { ...hook, qc };
}

function hint(chatIds: string[]) {
	Source.instances.at(-1)!.emit("chat_activity", JSON.stringify({ chatIds }));
}

function requested(index: number) {
	return JSON.parse(String(fetchMock.mock.calls[index][1]?.body)).chatIds;
}

test("one subscription and one batch serve many rows without per-row polling", async () => {
	const hook = await mount();
	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(requested(0)).toEqual([...ids].sort());
	expect(Source.instances).toHaveLength(1);
	expect(Source.instances[0].url).toContain("/api/chats/activity/events");
	expect(Source.instances[0].options).toEqual({ withCredentials: true });
	const more = Array.from({ length: 150 }, () => crypto.randomUUID());

	for (const id of more) snapshots.set(id, cursor(id));
	hook.rerender({ viewerId: "viewer", chats: [...ids, ...more] });
	await advance();
	expect(Source.instances).toHaveLength(1);
	expect(fetchMock).toHaveBeenCalledTimes(3);
	expect(requested(1)).toHaveLength(100);
	expect(requested(2)).toHaveLength(50);
	await advance(60_000);
	expect(fetchMock).toHaveBeenCalledTimes(3);

	for (const [input] of fetchMock.mock.calls) expect(String(input)).toContain("/activity/cursors");
	hook.unmount();
	expect(Source.instances[0].close).toHaveBeenCalledOnce();
});

test("non-open chat activity coalesces and compound read state survives navigation and reconnect", async () => {
	const hook = await mount();
	expect(hook.result.current.unread).toBe(true);
	act(() => advanceChatLastSeen("viewer", ids[1], cursor(ids[1])));
	expect(hook.result.current.unread).toBe(false);
	// No timestamp comparison: only the peer direction moves, at any message timestamp.
	snapshots.set(ids[1], cursor(ids[1], ["1", "2"]));

	for (let i = 0; i < 100; i++) hint([ids[1], ids[1]]);
	await advance();
	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(requested(1)).toEqual([ids[1]]);
	expect(hook.result.current.unread).toBe(true);
	act(() => advanceChatLastSeen("viewer", ids[1], cursor(ids[1], ["1", "2"])));
	// Agent receipt/fence traffic advances physical tails, not message positions.
	snapshots.set(ids[1], cursor(ids[1], ["1", "2"], "5"));
	hint([ids[1]]);
	await advance();
	expect(hook.result.current.unread).toBe(false);
	hook.rerender({ viewerId: "viewer", chats: [ids[0]] });
	await advance();
	hook.rerender({ viewerId: "viewer", chats: ids });
	await advance();
	expect(hook.result.current.unread).toBe(false);
	snapshots.set(ids[1], cursor(ids[1], ["2", "2"], "5"));
	Source.instances[0].emit("ready");
	await advance();
	expect(hook.result.current.unread).toBe(true);
	expect(Source.instances).toHaveLength(1);
});

test("hints during a slow refresh queue one follow-up and never cancel or regress an active read", async () => {
	const hook = await mount();
	let finish!: (response: Response) => void;
	let signal: AbortSignal | null | undefined;
	fetchMock.mockImplementationOnce((_input, init) => {
		signal = init?.signal;

		return new Promise((resolve) => {
			finish = resolve;
		});
	});
	hint([ids[1]]);
	await advance();

	for (let i = 0; i < 10; i++) {
		hint([ids[1]]);
		await advance();
	}

	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(signal?.aborted).toBe(false);
	snapshots.set(ids[1], cursor(ids[1], ["3", "2"]));
	await act(async () => finish(Response.json({ data: [{ chatId: ids[1], cursor: cursor(ids[1], ["2", "1"]) }] })));
	await advance();
	expect(fetchMock).toHaveBeenCalledTimes(3);
	expect(hook.result.current.activity[ids[1]]).toBe(snapshots.get(ids[1]));
	// Delayed and duplicate hints carry no cursor and cannot restore an old position.
	hint([ids[1]]);
	hint([ids[1]]);
	await advance();
	expect(hook.result.current.activity[ids[1]]).toBe(snapshots.get(ids[1]));
});

test("missed events, malformed input, and stream overflow repair authoritative cursors", async () => {
	const hook = await mount();

	for (const type of ["ready", "resync", "chat_activity"]) {
		const value = cursor(ids[0], [String(fetchMock.mock.calls.length + 1), "1"]);
		snapshots.set(ids[0], value);
		Source.instances[0].emit(type, "invalid");
		await advance();
		expect(hook.result.current.activity[ids[0]]).toBe(value);
	}
});

test("unsupported EventSource keeps one slow repair timer for the whole list", async () => {
	vi.stubGlobal("EventSource", undefined);
	const hook = await mount();
	snapshots.set(ids[0], cursor(ids[0], ["2", "1"]));
	await advance(300_101);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(hook.result.current.activity[ids[0]]).toBe(snapshots.get(ids[0]));
});

test("a missing chat loses its cached cursor while unavailable history retains the previous cursor", async () => {
	const hook = await mount();
	act(() => advanceChatLastSeen("viewer", ids[1], cursor(ids[1])));
	snapshots.delete(ids[0]);
	snapshots.set(ids[1], null);
	Source.instances[0].emit("ready");
	await advance();
	expect(hook.result.current.activity[ids[0]]).toBeUndefined();
	expect(hook.result.current.activity[ids[1]]).toBe(cursor(ids[1]));
	expect(decodeConversationCursor(getChatLastSeen("viewer", ids[1])!)).toEqual(
		decodeConversationCursor(cursor(ids[1])),
	);
});

test.each([401, 403])("viewer denial %i clears cached activity and stops stream and repair work", async (status) => {
	const hook = await mount();
	fetchMock.mockResolvedValue(Response.json({ error: "Unauthorized" }, { status }));
	hint(ids);
	await advance();
	expect(hook.result.current.activity).toEqual({});
	expect(Source.instances[0].close).toHaveBeenCalledOnce();
	await advance(600_000);
	expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("switching viewers aborts old reads, clears cached cursors, and ignores late responses", async () => {
	const hook = await mount();
	let finish!: (response: Response) => void;
	let signal: AbortSignal | null | undefined;
	fetchMock.mockImplementationOnce((_input, init) => {
		signal = init?.signal;

		return new Promise((resolve) => {
			finish = resolve;
		});
	});
	hint(ids);
	await advance();
	snapshots.clear();
	hook.rerender({ viewerId: "other", chats: ids });
	await advance();
	expect(signal?.aborted).toBe(true);
	expect(Source.instances[0].close).toHaveBeenCalledOnce();
	await act(async () => finish(Response.json({ data: ids.map((chatId) => ({ chatId, cursor: cursor(chatId) })) })));
	await advance();
	expect(hook.result.current.activity).toEqual({});
	expect(hook.qc.getQueryData(["chats", "activity", "viewer"])).toBeUndefined();
});
