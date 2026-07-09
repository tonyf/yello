import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mergePresenceDelta, PresenceProvider, usePresenceSnapshots } from "@/lib/presence";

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

describe("PresenceProvider", () => {
	test("creates one global session and cleans it up with the scoped token", async () => {
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/presence/sessions" && init?.method === "POST") {
				return jsonResponse({
					sessionId: "session-1",
					token: "token-1",
					expiresAt: "2026-07-09T12:01:00.000Z",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				});
			}
			if (url === "/api/presence/sessions/session-1" && init?.method === "DELETE") {
				return new Response(null, { status: 204 });
			}
			return jsonResponse({ error: `unexpected ${init?.method ?? "GET"} ${url}` }, 500);
		});

		const view = render(
			<PresenceProvider>
				<div>dashboard</div>
			</PresenceProvider>,
		);

		await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/presence/sessions", expect.any(Object)));
		view.unmount();
		await waitFor(() => {
			const deleteCall = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
			expect(deleteCall?.[0]).toBe("/api/presence/sessions/session-1");
			expect((deleteCall?.[1]?.headers as Record<string, string>)["x-presence-token"]).toBe("token-1");
		});
	});
});

describe("usePresenceSnapshots", () => {
	test("updates the query cache from EventSource messages", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				chatId: "chat-1",
				snapshots: [{ userId: "user-1", status: "offline", state: null, kind: null, chatStatus: "offline" }],
			}),
		);

		renderWithQuery(<PresenceStatus />);
		expect(await screen.findByText("offline")).toBeInTheDocument();
		expect(MockEventSource.instances[0]?.url).toBe("/api/presence/events?userIds=user-1&chatId=chat-1");
		expect(MockEventSource.instances[0]?.withCredentials).toBe(true);

		MockEventSource.instances[0]?.emit("presence", {
			available: true,
			asOf: "2026-07-09T12:00:05.000Z",
			chatId: "chat-1",
			snapshots: [
				{ userId: "user-1", status: "online", state: "active", kind: "agent", chatStatus: "active_in_chat" },
			],
		});

		expect(await screen.findByText("online")).toBeInTheDocument();
		expect(MockEventSource.instances).toHaveLength(1);
	});

	test("merges partial invalidation snapshots without dropping unchanged users", () => {
		const current = {
			available: true,
			asOf: "2026-07-09T12:00:00.000Z",
			chatId: null,
			snapshots: [
				{ userId: "user-1", status: "offline" as const, state: null, kind: null },
				{ userId: "user-2", status: "online" as const, state: "idle" as const, kind: "agent" as const },
			],
		};
		const merged = mergePresenceDelta(current, {
			...current,
			asOf: "2026-07-09T12:00:01.000Z",
			snapshots: [{ userId: "user-1", status: "online", state: "active", kind: "web" }],
		});

		expect(merged.snapshots).toEqual([
			{ userId: "user-1", status: "online", state: "active", kind: "web" },
			{ userId: "user-2", status: "online", state: "idle", kind: "agent" },
		]);
	});
});

function PresenceStatus() {
	const { data } = usePresenceSnapshots(["user-1"], "chat-1", true);
	return <div>{data?.snapshots[0]?.status ?? "loading"}</div>;
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
