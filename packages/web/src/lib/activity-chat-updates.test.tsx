import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
	decodeConversationCursor,
	DirectionalStreamError,
	encodeConversationCursor,
	newDirectionalLayout,
} from "@yellobook/server/directional-protocol";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useActivityChatUpdates } from "./activity-chat-updates";

const mocks = vi.hoisted(() => ({ stream: vi.fn() }));

vi.mock("./activity-chat-stream", () => ({ streamVisibleChats: mocks.stream }));

const ids = [
	"10000000-0000-4000-8000-000000000001",
	"10000000-0000-4000-8000-000000000002",
	"10000000-0000-4000-8000-000000000003",
];

const a = "20000000-0000-4000-8000-000000000001",
	b = "20000000-0000-4000-8000-000000000002";

const layouts = ids.map((id) => newDirectionalLayout(id, a, b));

const connections: { ids: string[]; signal: AbortSignal }[] = [];

function preview(id: string, at: string) {
	const layout = layouts[ids.indexOf(id)];

	return {
		chatId: id,
		available: true,
		cursor: encodeConversationCursor({
			v: 2,
			chatId: id,
			fromAgentId: null,
			directions: layout.directions.map((d) => ({ ...d, position: "1", tail: "1" })),
		}),
		entry: {
			id: `message-${id}`,
			occurredAt: at,
			kind: "message",
			source: { id, kind: "chat", name: "Chat" },
			from: { id: a, name: "A", kind: "agent", image: null },
			to: { id: b, name: "B", kind: "agent", image: null },
			preview: "Hello",
			truncated: false,
		},
	};
}

async function advance(ms: number) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

function setup() {
	vi.useFakeTimers();
	connections.length = 0;
	const at = new Date().toISOString();

	const fetch = vi.fn(async (_input: unknown, init: RequestInit) =>
		Response.json({ data: JSON.parse(String(init.body)).chatIds.map((id: string) => preview(id, at)) }),
	);

	vi.stubGlobal("fetch", fetch);
	mocks.stream.mockReset();
	mocks.stream.mockImplementation(async (seeds, signal, callbacks) => {
		connections.push({ ids: seeds.map((s: { chatId: string }) => s.chatId), signal });
		callbacks.connection(true);
		await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
	});
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	const hook = renderHook(({ selected, enabled }) => useActivityChatUpdates("viewer", selected, enabled), {
		initialProps: { selected: [ids[0]], enabled: true },
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});

	return { hook, client, fetch };
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("coalesces rapid scrolling, limits reconnects, and leaves one connection for the final visible set", async () => {
	const { hook, client, fetch } = setup();
	await advance(351);
	await advance(1);
	expect(fetch).toHaveBeenCalledOnce();
	expect(connections).toHaveLength(1);

	for (let i = 0; i < 12; i++) {
		hook.rerender({ selected: [ids[i % 3]], enabled: true });
		await advance(80);
	}

	expect(connections).toHaveLength(1);
	expect(fetch).toHaveBeenCalledOnce();
	hook.rerender({ selected: [ids[1], ids[2]], enabled: true });
	await advance(1_100);
	await advance(1);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(connections).toHaveLength(2);
	expect(connections[0].signal.aborted).toBe(true);
	expect(connections[1].ids).toEqual([ids[1], ids[2]]);
	hook.rerender({ selected: [ids[2], ids[1]], enabled: true });
	await advance(2_000);
	expect(connections).toHaveLength(2);
	hook.unmount();
	expect(connections[1].signal.aborted).toBe(true);
	client.clear();
});

it("closes immediately when hidden, pauses preview polling, and stops tailing idle chats", async () => {
	const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	const { hook, client, fetch } = setup();
	await advance(351);
	await advance(1);
	expect(connections).toHaveLength(1);
	act(() => {
		visibility.mockReturnValue("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
	});
	expect(connections[0].signal.aborted).toBe(true);
	await advance(30_000);
	expect(fetch).toHaveBeenCalledOnce();
	act(() => {
		visibility.mockReturnValue("visible");
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await advance(1);
	expect(connections).toHaveLength(2);
	await advance(35_000);
	expect(connections[1].signal.aborted).toBe(true);
	expect(hook.result.current.activeChatIds).toEqual([]);
	hook.unmount();
	client.clear();
});

it("keeps its subscription when a preview refresh returns the same chats in a different order", async () => {
	const { hook, client, fetch } = setup();
	hook.rerender({ selected: [ids[0], ids[1]], enabled: true });
	await advance(351);
	await advance(1);
	expect(connections).toHaveLength(1);
	fetch.mockImplementation(async (_input: unknown, init: RequestInit) =>
		Response.json({
			data: JSON.parse(String(init.body))
				.chatIds.reverse()
				.map((id: string) => preview(id, new Date().toISOString())),
		}),
	);
	await act(() => client.invalidateQueries({ queryKey: ["activity-chat-previews"] }));
	await advance(1);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(connections).toHaveLength(1);
	expect(connections[0].signal.aborted).toBe(false);
	hook.unmount();
	client.clear();
});

it.each(["history_gap", "malformed_record"])(
	"surfaces %s and automatically reconnects from a fresh snapshot",
	async (code) => {
		const { hook, client, fetch } = setup();
		mocks.stream.mockRejectedValueOnce(new DirectionalStreamError(code));
		await advance(351);
		await advance(1);
		expect(hook.result.current.isError).toBe(true);
		expect(hook.result.current.connected).toBe(false);
		expect(hook.result.current.entries).toHaveLength(1);
		const oldCursor = mocks.stream.mock.calls.at(-1)![0][0].cursor;
		fetch.mockImplementation(async (_input, init) =>
			Response.json({
				data: JSON.parse(String(init.body)).chatIds.map((id: string) => {
					const fresh = preview(id, new Date().toISOString());
					const cursor = decodeConversationCursor(fresh.cursor);
					fresh.cursor = encodeConversationCursor({
						...cursor,
						directions: cursor.directions.map((d) => ({ ...d, position: "20", tail: "20" })),
					});

					return fresh;
				}),
			}),
		);
		await advance(14_000);
		expect(connections).toHaveLength(0);
		await advance(1_100);
		expect(connections).toHaveLength(1);
		expect(hook.result.current.connected).toBe(true);
		expect(hook.result.current.isError).toBe(false);
		const cursor = mocks.stream.mock.calls.at(-1)![0][0].cursor;
		expect(cursor).not.toBe(oldCursor);
		expect(decodeConversationCursor(cursor).directions.every((d) => d.position === "20")).toBe(true);
		hook.unmount();
		client.clear();
	},
);

it("cancels terminal-error recovery when the page is hidden", async () => {
	const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	const { hook, client, fetch } = setup();
	mocks.stream.mockRejectedValueOnce(new DirectionalStreamError("history_gap"));
	await advance(351);
	await advance(1);
	expect(hook.result.current.isError).toBe(true);
	act(() => {
		visibility.mockReturnValue("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await advance(35_000);
	expect(fetch).toHaveBeenCalledOnce();
	expect(connections).toHaveLength(0);
	hook.unmount();
	client.clear();
});
