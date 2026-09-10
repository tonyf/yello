import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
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

function renderWithQuery(ui: ReactElement) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});

	return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

afterEach(() => {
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
