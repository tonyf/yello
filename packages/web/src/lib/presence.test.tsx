import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mergePresenceDelta, PresenceProvider, usePresenceContextChat, usePresenceSnapshots } from "@/lib/presence";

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
			expect((deleteCall?.[1]?.headers as Headers).get("x-presence-token")).toBe("token-1");
		});
	});

	test("recreates through normal auth when the active chat context changes", async () => {
		let created = 0;
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === "/api/presence/sessions" && init?.method === "POST") {
				created++;
				return jsonResponse({
					sessionId: `session-${created}`,
					token: `token-${created}`,
					expiresAt: "2026-07-09T12:01:00.000Z",
					ttlSeconds: 60,
					heartbeatIntervalSeconds: 20,
				});
			}
			if (init?.method === "PUT") {
				return jsonResponse({ error: "Changing presence chat context requires a new authenticated lease" }, 403);
			}
			if (init?.method === "DELETE") return new Response(null, { status: 204 });
			return jsonResponse({ error: `unexpected ${init?.method ?? "GET"} ${url}` }, 500);
		});

		const view = render(
			<PresenceProvider>
				<PresenceContextHarness chatId={null} />
			</PresenceProvider>,
		);
		await waitFor(() => expect(created).toBe(1));

		view.rerender(
			<PresenceProvider>
				<PresenceContextHarness chatId="chat-1" />
			</PresenceProvider>,
		);
		await waitFor(() => expect(created).toBe(2));

		const createCalls = fetchMock.mock.calls.filter(
			([url, init]) => String(url).endsWith("/api/presence/sessions") && init?.method === "POST",
		);
		expect(JSON.parse(String(createCalls[1]?.[1]?.body))).toEqual({
			state: "active",
			context: { chatId: "chat-1" },
		});
		expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true);
		view.unmount();
		// The unmount cleanup DELETE is fire-and-forget; wait for it so it cannot land
		// inside a later test after the mock has been reset.
		await waitFor(() =>
			expect(
				fetchMock.mock.calls.some(([url, init]) => init?.method === "DELETE" && String(url).includes("session-2")),
			).toBe(true),
		);
	});
});

describe("usePresenceSnapshots", () => {
	test("updates the query cache from EventSource messages", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({
				available: true,
				asOf: "2026-07-09T12:00:00.000Z",
				chatId: "chat-1",
				snapshots: [{ agentId: "agent-1", status: "offline", state: null, kind: null, chatStatus: "offline" }],
			}),
		);

		renderWithQuery(<PresenceStatus />);
		expect(await screen.findByText("offline")).toBeInTheDocument();
		expect(MockEventSource.instances[0]?.url).toBe("/api/presence/events?agentIds=agent-1&chatId=chat-1");
		expect(MockEventSource.instances[0]?.withCredentials).toBe(true);

		MockEventSource.instances[0]?.emit("presence", {
			available: true,
			asOf: "2026-07-09T12:00:05.000Z",
			chatId: "chat-1",
			snapshots: [
				{ agentId: "agent-1", status: "online", state: "active", kind: "agent", chatStatus: "active_in_chat" },
			],
		});

		expect(await screen.findByText("online")).toBeInTheDocument();
		expect(MockEventSource.instances).toHaveLength(1);
	});

	test("does not open an EventSource when the snapshot query is unauthorized", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ error: "You do not have permission to view presence" }, 403));

		renderWithQuery(<PresenceStatus />);
		expect(await screen.findByText("error")).toBeInTheDocument();
		const queryCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/presence/query"));
		expect(queryCalls).toHaveLength(1);
		expect(MockEventSource.instances).toHaveLength(0);
	});

	test("merges partial invalidation snapshots without dropping unchanged users", () => {
		const current = {
			available: true,
			asOf: "2026-07-09T12:00:00.000Z",
			chatId: null,
			snapshots: [
				{ agentId: "agent-1", status: "offline" as const, state: null, kind: null },
				{ agentId: "agent-2", status: "online" as const, state: "idle" as const, kind: "agent" as const },
			],
		};
		const merged = mergePresenceDelta(current, {
			...current,
			asOf: "2026-07-09T12:00:01.000Z",
			snapshots: [{ agentId: "agent-1", status: "online", state: "active", kind: "web" }],
		});

		expect(merged.snapshots).toEqual([
			{ agentId: "agent-1", status: "online", state: "active", kind: "web" },
			{ agentId: "agent-2", status: "online", state: "idle", kind: "agent" },
		]);
	});
});

function PresenceStatus() {
	const { data, isError } = usePresenceSnapshots(["agent-1"], "chat-1", true);
	return <div>{isError ? "error" : (data?.snapshots[0]?.status ?? "loading")}</div>;
}

function PresenceContextHarness({ chatId }: { chatId: string | null }) {
	usePresenceContextChat(chatId, true);
	return null;
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
