import { act, renderHook, waitFor } from "@testing-library/react";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "./api-client";
import { useChatMessages } from "./chat-stream";

const mocks = vi.hoisted(() => ({ history: vi.fn(), stream: vi.fn() }));

vi.mock("./api-client", async (original) => ({
	...(await original<typeof import("./api-client")>()),
	api: { chats: { ":chatId": { messages: { $get: mocks.history, stream: { $get: mocks.stream } } } } },
	parseApiResponse: (result: Promise<unknown>) => result,
}));

function entry(position: number) {
	return {
		direction: { streamId: "peer", generation: "generation", agentId: "peer" },
		position: String(position),
		timestamp: new Date().toISOString(),
		record: { type: "chat.message", message: { content: String(position) } },
	};
}

const page = { data: [entry(9)], cursor: "earlier", liveCursor: "live", receipts: [], hasMore: true };

beforeEach(() => {
	mocks.history.mockReset().mockResolvedValue(page);
	mocks.stream.mockReset().mockImplementation(() => Promise.resolve(new Response(new ReadableStream())));
});

afterEach(() => vi.useRealTimers());

test("initial history is bounded and older pages load only on demand", async () => {
	const hook = renderHook(() => useChatMessages("chat"));
	await waitFor(() => expect(hook.result.current.status).toBe("live"));
	expect(mocks.history).toHaveBeenCalledTimes(1);
	expect(mocks.stream.mock.calls[0][1].init.headers).toEqual({ Accept: "text/event-stream" });
	expect(mocks.history.mock.calls[0][0].query).toEqual({ before: "tail", limit: "100" });
	expect(hook.result.current.hasEarlier).toBe(true);
	mocks.history.mockResolvedValue({ ...page, data: [entry(8)], hasMore: false });
	act(() => hook.result.current.loadEarlier());
	await waitFor(() => expect(hook.result.current.events).toHaveLength(2));
	expect(hook.result.current.events.map((event) => event.position)).toEqual(["8", "9"]);
	expect(hook.result.current.latestCursor).toBe("live");
	expect(hook.result.current.hasEarlier).toBe(false);
	hook.unmount();
});

test("initial history retries transient failure without reopening the chat", async () => {
	vi.useFakeTimers();
	mocks.history.mockRejectedValueOnce(new TypeError("network unavailable"));
	const hook = renderHook(() => useChatMessages("chat"));
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1000);
	});
	expect(mocks.history).toHaveBeenCalledTimes(2);
	expect(hook.result.current.events).toHaveLength(1);
	expect(hook.result.current.status).toBe("live");
	hook.unmount();
});

test("live rate limiting honors Retry-After before reconnecting", async () => {
	vi.useFakeTimers();
	mocks.stream.mockRejectedValueOnce(new ApiError("Rate limited", 429, undefined, undefined, 3));
	const hook = renderHook(() => useChatMessages("chat"));
	await act(async () => {
		await vi.advanceTimersByTimeAsync(2000);
	});
	expect(mocks.stream).toHaveBeenCalledTimes(1);
	expect(hook.result.current.status).toBe("reconnecting");
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1000);
	});
	expect(mocks.stream).toHaveBeenCalledTimes(2);
	expect(hook.result.current.status).toBe("live");
	hook.unmount();
});

for (const status of [403, 409]) {
	test(`terminal older-history failure ${status} remains visible and stops cursor retries`, async () => {
		const hook = renderHook(() => useChatMessages("chat"));
		await waitFor(() => expect(hook.result.current.status).toBe("live"));
		const error = new ApiError("Earlier history unavailable", status);
		mocks.history.mockRejectedValue(error);
		act(() => hook.result.current.loadEarlier());
		await waitFor(() => expect(hook.result.current.status).toBe("error"));
		expect(hook.result.current.error).toBe(error);
		expect(hook.result.current.events).toHaveLength(1);
		expect(hook.result.current.hasEarlier).toBe(false);
		expect(hook.result.current.isLoadingEarlier).toBe(false);
		act(() => hook.result.current.loadEarlier());
		expect(mocks.history).toHaveBeenCalledTimes(2);
		hook.unmount();
	});
}

test("an older replayed receipt cannot undo acknowledgment from initial metadata", async () => {
	const chatId = crypto.randomUUID();
	const [sender, receiver] = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID()).directions;

	const receipt = {
		v: 2,
		type: "chat.receipt",
		chatId,
		authorAgentId: receiver.agentId,
		operationId: crypto.randomUUID(),
		recordIndex: 0,
		peerStreamId: sender.streamId,
		peerGeneration: sender.generation,
		nextPosition: "12",
		batchId: "batch",
	};

	mocks.history.mockResolvedValue({ ...page, data: [{ ...entry(11), direction: sender }], receipts: [{ receipt }] });

	const frame = {
		direction: receiver,
		position: "3",
		timestamp: new Date().toISOString(),
		record: { ...receipt, nextPosition: "10" },
	};

	mocks.stream.mockResolvedValueOnce(
		new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(
						new TextEncoder().encode(`event: receipt\nid: replayed-older\ndata: ${JSON.stringify(frame)}\n\n`),
					);
					controller.close();
				},
			}),
		),
	);
	const hook = renderHook(() => useChatMessages(chatId));
	await waitFor(() => expect(hook.result.current.latestCursor).toBe("replayed-older"));
	expect(hook.result.current.events[0].acknowledged).toBe(true);
	hook.unmount();
});
