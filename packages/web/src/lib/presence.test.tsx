import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mergePresenceDelta, usePresenceSnapshots } from "@/lib/presence";

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

vi.stubGlobal("fetch", fetchMock);

class MockEventSource {
	static instances: MockEventSource[] = [];
	readonly listeners = new Map<string, (event: MessageEvent<string>) => void>();
	readonly url: string;
	readonly withCredentials: boolean | undefined;
	close = vi.fn();

	constructor(url: string, init?: EventSourceInit) {
		this.url = url;
		this.withCredentials = init?.withCredentials;
		MockEventSource.instances.push(this);
	}

	addEventListener(event: string, listener: EventListenerOrEventListenerObject) {
		this.listeners.set(event, listener as (event: MessageEvent<string>) => void);
	}

	emit(event: string, data: unknown) {
		this.listeners.get(event)?.({ data: JSON.stringify(data) } as MessageEvent<string>);
	}
}

vi.stubGlobal("EventSource", MockEventSource);

const clients: QueryClient[] = [];

function renderWithQuery(ui: ReactElement) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});

	clients.push(queryClient);

	return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

afterEach(() => {
	cleanup();

	for (const client of clients.splice(0)) client.clear();
	vi.useRealTimers();
	fetchMock.mockReset();
	MockEventSource.instances = [];
});

describe("usePresenceSnapshots", () => {
	test("updates the query cache from EventSource messages", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				snapshots: [{ agentId: "agent-1", status: "offline", state: null }],
			}),
		);

		renderWithQuery(<PresenceStatus />);
		expect(await screen.findByText("offline")).toBeInTheDocument();
		expect(MockEventSource.instances[0]?.url).toBe("/api/presence/events?agentIds=agent-1");
		expect(MockEventSource.instances[0]?.withCredentials).toBe(true);

		MockEventSource.instances[0]?.emit("presence", {
			available: true,
			asOf: "2026-07-09T12:00:05.000Z",
			snapshots: [{ agentId: "agent-1", status: "online", state: "active" }],
		});

		expect(await screen.findByText("online")).toBeInTheDocument();
		expect(MockEventSource.instances).toHaveLength(1);
	});

	test("splits more than 100 agents into bounded requests and streams, then merges them", async () => {
		fetchMock.mockImplementation(async (input) => {
			const ids = new URL(String(input), "http://localhost").searchParams.get("agentIds")?.split(",") ?? [];

			return jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				snapshots: ids.map((agentId) => ({ agentId, status: "offline", state: null })),
			});
		});
		const ids = Array.from({ length: 250 }, (_, index) => `agent-${String(index).padStart(3, "0")}`);
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		clients.push(queryClient);

		const { result } = renderHook(() => usePresenceSnapshots(ids), {
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
			),
		});

		await waitFor(() => expect(result.current.data?.snapshots).toHaveLength(250));

		const sizes = fetchMock.mock.calls.map(
			([input]) => new URL(String(input), "http://localhost").searchParams.get("agentIds")?.split(",").length,
		);

		expect(sizes.sort()).toEqual([100, 100, 50]);
		await waitFor(() => expect(MockEventSource.instances).toHaveLength(3));
		// A later batch opening its stream never reopens an earlier one.
		expect(MockEventSource.instances.filter((source) => source.close.mock.calls.length)).toHaveLength(0);
		expect(
			MockEventSource.instances.map(
				(source) => new URL(source.url, "http://localhost").searchParams.get("agentIds")?.split(",").length,
			),
		).toEqual([100, 100, 50]);

		act(() =>
			MockEventSource.instances[2]?.emit("presence", {
				available: true,
				asOf: "2026-07-09T12:00:05.000Z",
				snapshots: [{ agentId: "agent-249", status: "online", state: "active" }],
			}),
		);
		await waitFor(() =>
			expect(result.current.data?.snapshots.find(({ agentId }) => agentId === "agent-249")?.status).toBe("online"),
		);
		expect(result.current.data?.snapshots.find(({ agentId }) => agentId === "agent-000")?.status).toBe("offline");
	});

	test("a denied batch leaves only its own agents without presence", async () => {
		fetchMock.mockImplementation(async (input) => {
			const ids = new URL(String(input), "http://localhost").searchParams.get("agentIds")?.split(",") ?? [];

			if (ids.includes("agent-149")) return jsonResponse({ error: "Presence is not visible" }, 403);

			return jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				snapshots: ids.map((agentId) => ({ agentId, status: "online", state: "active" })),
			});
		});

		const ids = Array.from({ length: 150 }, (_, index) => `agent-${String(index).padStart(3, "0")}`);
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		clients.push(queryClient);

		const { result } = renderHook(() => usePresenceSnapshots(ids), {
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
			),
		});

		await waitFor(() => expect(result.current.data?.snapshots).toHaveLength(100));
		expect(result.current.data?.available).toBe(true);
		expect(result.current.isError).toBe(false);
		expect(result.current.data?.snapshots.some(({ agentId }) => agentId === "agent-149")).toBe(false);
		await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
	});

	test("does not open an EventSource when the snapshot query is unauthorized", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ error: "You do not have permission to view presence" }, 403));

		renderWithQuery(<PresenceStatus />);
		expect(await screen.findByText("error")).toBeInTheDocument();
		const queryCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/presence/snapshots"));
		expect(queryCalls).toHaveLength(1);
		expect(MockEventSource.instances).toHaveLength(0);
	});

	test("merges partial invalidation snapshots without dropping unchanged agents", () => {
		const current = {
			available: true,
			asOf: "2026-07-09T12:00:00.000Z",
			snapshots: [
				{ agentId: "agent-1", status: "offline" as const, state: null },
				{ agentId: "agent-2", status: "online" as const, state: "idle" as const },
			],
		};

		const merged = mergePresenceDelta(current, {
			...current,
			asOf: "2026-07-09T12:00:01.000Z",
			snapshots: [{ agentId: "agent-1", status: "online", state: "active" }],
		});

		expect(merged.snapshots).toEqual([
			{ agentId: "agent-1", status: "online", state: "active" },
			{ agentId: "agent-2", status: "online", state: "idle" },
		]);
	});
});

function PresenceStatus() {
	const { data, isError } = usePresenceSnapshots(["agent-1"], true);

	return <div>{isError ? "error" : (data?.snapshots[0]?.status ?? "loading")}</div>;
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const offline = {
	available: true,
	asOf: "2026-09-11T00:00:00.000Z",
	snapshots: [{ agentId: "agent-1", status: "offline", state: null }],
};

const online = { ...offline, snapshots: [{ agentId: "agent-1", status: "online", state: "active" }] };

async function streamingHook(initial = offline) {
	fetchMock.mockImplementation(async () => jsonResponse(initial));
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	clients.push(client);

	const hook = renderHook(
		({ ids }) => {
			const query = usePresenceSnapshots(ids);

			return { data: query.data, isError: query.isError, isFetching: query.isFetching };
		},
		{
			initialProps: { ids: initial.snapshots.map((snapshot) => snapshot.agentId) },
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		},
	);

	await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
	const source = MockEventSource.instances[0];

	if (!source) throw new Error("Missing presence source");
	vi.useFakeTimers();
	await act(async () => {
		source.emit("presence-initial", initial);
	});

	return { ...hook, client, source };
}

async function advance(ms: number) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

test("healthy full snapshots replace REST polling across reconciliation and reconnect", async () => {
	const f = await streamingHook();

	for (let i = 0; i < 4; i++) {
		await advance(60_000);
		await act(async () => {
			f.source.emit(i % 2 ? "presence-initial" : "presence-reconcile", online);
		});
	}

	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(f.result.current.data?.snapshots[0].status).toBe("online");
	expect(MockEventSource.instances).toHaveLength(1);
	f.unmount();
	expect(f.source.close).toHaveBeenCalledOnce();
	f.client.clear();
	expect(vi.getTimerCount()).toBe(0);
});

test.each(["error", "malformed"] as const)(
	"%s stream resumes REST repair until a valid full snapshot",
	async (failure) => {
		const f = await streamingHook();
		await act(async () => {
			f.source.emit(failure === "error" ? "error" : "presence", {});
		});
		await advance(60_000);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await act(async () => {
			f.source.emit("presence-reconcile", online);
		});
		await advance(60_000);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	},
);

test("a silent stream repairs after 75 seconds even while partial updates continue", async () => {
	const f = await streamingHook();
	await advance(60_000);
	await act(async () => {
		f.source.emit("presence", online);
	});
	await advance(14_999);
	expect(fetchMock).toHaveBeenCalledTimes(1);
	await advance(1);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	await advance(60_000);
	expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("fallback authorization denial closes SSE and stops automatic retries", async () => {
	const f = await streamingHook();
	fetchMock.mockImplementation(async () => jsonResponse({ error: "Presence is no longer visible" }, 403));
	await act(async () => {
		f.source.emit("error", {});
	});
	await advance(60_000);
	await advance(1);
	expect(f.result.current.isError).toBe(true);
	expect(f.source.close).toHaveBeenCalledOnce();
	await advance(180_000);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(MockEventSource.instances).toHaveLength(1);
});

test("new watched agents do not inherit the old subscription's healthy state", async () => {
	const f = await streamingHook();
	f.rerender({ ids: ["agent-2"] });
	await advance(1);
	await advance(1);
	expect(f.source.close).toHaveBeenCalledOnce();
	expect(MockEventSource.instances).toHaveLength(2);
	// The new source has not supplied a full snapshot, so REST repair stays enabled.
	await advance(60_000);
	expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("a full stream snapshot cancels an older fallback request before it can overwrite the cache", async () => {
	const f = await streamingHook();
	const response = Promise.withResolvers<Response>();
	fetchMock.mockImplementation(() => response.promise);
	await act(async () => {
		f.source.emit("error", {});
	});
	await advance(60_000);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	await act(async () => {
		f.source.emit("presence-initial", online);
	});
	expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
	await act(async () => {
		response.resolve(jsonResponse(offline));
	});
	await advance(1);
	expect(f.result.current.data?.snapshots[0].status).toBe("online");
});

test("browsers without EventSource retain periodic REST reconciliation", async () => {
	vi.stubGlobal("EventSource", undefined);

	try {
		fetchMock.mockImplementation(async () => jsonResponse(offline));
		renderWithQuery(<PresenceStatus />);
		expect(await screen.findByText("offline")).toBeInTheDocument();
		// Remount under controlled time so React Query's polling timer is also controlled.
		cleanup();
		vi.useFakeTimers();
		renderWithQuery(<PresenceStatus />);
		await advance(1);
		await advance(1);
		const initialCalls = fetchMock.mock.calls.length;
		await advance(60_000);
		expect(fetchMock).toHaveBeenCalledTimes(initialCalls + 1);
		expect(MockEventSource.instances).toHaveLength(0);
	} finally {
		vi.stubGlobal("EventSource", MockEventSource);
	}
});

test.each(["snapshot", "forbidden"] as const)(
	"partial deltas preserve an in-flight full repair returning %s",
	async (outcome) => {
		const initial = {
			...offline,
			snapshots: [...offline.snapshots, { agentId: "agent-2", status: "online", state: null }],
		};

		const f = await streamingHook(initial);
		const repair = Promise.withResolvers<Response>();
		fetchMock.mockImplementation(() => repair.promise);
		await act(async () => {
			f.source.emit("error", {});
		});
		await advance(60_000);
		expect(fetchMock).toHaveBeenCalledTimes(2);

		for (let i = 0; i < 3; i++) {
			await act(async () => {
				f.source.emit("presence", online);
			});
			await advance(10_000);
		}

		expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
		expect(f.result.current.isFetching).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(f.result.current.data?.snapshots.find((snapshot) => snapshot.agentId === "agent-2")?.status).toBe(
			"online",
		);

		const repaired = {
			...online,
			snapshots: [...online.snapshots, { agentId: "agent-2", status: "offline", state: null }],
		};

		await act(async () => {
			repair.resolve(outcome === "forbidden" ? jsonResponse({ error: "Forbidden" }, 403) : jsonResponse(repaired));
		});
		await advance(1);

		if (outcome === "forbidden") {
			expect(f.result.current.isError).toBe(true);
			expect(f.source.close).toHaveBeenCalledOnce();
			await advance(120_000);
			expect(fetchMock).toHaveBeenCalledTimes(2);
		} else {
			expect(f.result.current.data?.snapshots).toEqual(repaired.snapshots);
			expect(f.result.current.isFetching).toBe(false);
		}
	},
);
