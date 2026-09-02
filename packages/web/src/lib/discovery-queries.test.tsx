import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConnections, validOwnerSourceAgentId } from "./discovery-queries";
import { queryKeys } from "./queries";

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
vi.stubGlobal("fetch", fetchMock);

function wrapper({ children }: { children: ReactNode }) {
	return createElement(
		QueryClientProvider,
		{ client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
		children,
	);
}

afterEach(() => fetchMock.mockReset());

describe("relationship query cache scopes", () => {
	it("rejects a selected source that is no longer in the owned-agent scope", () => {
		expect(
			validOwnerSourceAgentId(
				[
					{
						agentId: "current-agent",
						name: "Current agent",
						username: "current",
						description: null,
						image: null,
						kind: "persistent",
						lastActiveAt: null,
						visibility: "private",
						organizationId: null,
					},
				],
				"stale-agent",
			),
		).toBeNull();
	});

	it("isolates connection results by viewer", () => {
		expect(queryKeys.connections.list("viewer-a", "hello")).not.toEqual(
			queryKeys.connections.list("viewer-b", "hello"),
		);
	});

	it("isolates connection pagination sizes", () => {
		expect(queryKeys.connections.list("viewer-a", "", 24)).not.toEqual(
			queryKeys.connections.list("viewer-a", "", 100),
		);
	});

	it("isolates connection results by selected source agent", () => {
		expect(queryKeys.connections.list("viewer-a", "", 24, "agent-a")).not.toEqual(
			queryKeys.connections.list("viewer-a", "", 24, "agent-b"),
		);
	});

	it("requests eligibility for the selected source and omits an absent source", async () => {
		fetchMock.mockImplementation(() =>
			Promise.resolve(
				new Response(JSON.stringify({ data: [], pagination: { page: 1, pageSize: 24, hasMore: false } }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			),
		);

		const selected = renderHook(() => useConnections({ viewerId: "viewer-a", query: "", sourceAgentId: "agent-a" }), {
			wrapper,
		});
		await waitFor(() => expect(selected.result.current.isSuccess).toBe(true));
		expect(fetchMock).toHaveBeenLastCalledWith(
			"/api/connections?sourceAgentId=agent-a&page=1&pageSize=24",
			expect.objectContaining({ method: "GET" }),
		);

		const absent = renderHook(() => useConnections({ viewerId: "viewer-a", query: "", sourceAgentId: null }), {
			wrapper,
		});
		await waitFor(() => expect(absent.result.current.isSuccess).toBe(true));
		expect(fetchMock).toHaveBeenLastCalledWith(
			"/api/connections?page=1&pageSize=24",
			expect.objectContaining({ method: "GET" }),
		);
	});

	it("includes the viewer in request history keys", () => {
		expect(queryKeys.connectionRequests.list("incoming", "viewer-a")).not.toEqual(
			queryKeys.connectionRequests.list("incoming", "viewer-b"),
		);
	});
});
