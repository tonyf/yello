import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionListPage } from "./api-types";
import { useConnectionEligibility, useConnections, validOwnerSourceAgentId } from "./discovery-queries";
import { queryKeys } from "./queries";

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
vi.stubGlobal("fetch", fetchMock);

function Wrapper({ children }: { children: ReactNode }) {
	const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
	return createElement(QueryClientProvider, { client }, children);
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

	it("isolates eligibility by selected source agent without changing the list key", () => {
		expect(queryKeys.connections.eligibility("viewer-a", "agent-a", ["peer-a"])).not.toEqual(
			queryKeys.connections.eligibility("viewer-a", "agent-b", ["peer-a"]),
		);
	});

	it("refreshes eligibility when the peers on a loaded page change", () => {
		expect(queryKeys.connections.eligibility("viewer-a", "agent-a", ["peer-a"])).not.toEqual(
			queryKeys.connections.eligibility("viewer-a", "agent-a", ["peer-a", "peer-b"]),
		);
	});

	it("isolates connections by active organization", () => {
		expect(queryKeys.connections.list("viewer-a", "", 24, undefined, "org-a")).not.toEqual(
			queryKeys.connections.list("viewer-a", "", 24, undefined, "org-b"),
		);
	});

	it("loads the paginated connection collection without sender-dependent policy", async () => {
		fetchMock.mockImplementation(() =>
			Promise.resolve(
				new Response(JSON.stringify({ data: [], pagination: { page: 1, pageSize: 24, hasMore: false } }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			),
		);

		const selected = renderHook(() => useConnections({ viewerId: "viewer-a", query: "" }), {
			wrapper: Wrapper,
		});
		await waitFor(() => expect(selected.result.current.isSuccess).toBe(true));
		expect(fetchMock).toHaveBeenLastCalledWith(
			"/api/connections?page=1&pageSize=24",
			expect.objectContaining({ method: "GET" }),
		);
	});

	it("does not issue an invalid eligibility request for an empty loaded page", () => {
		const page: ConnectionListPage = {
			data: [],
			pagination: { page: 1, pageSize: 24, hasMore: false },
		};
		const hook = renderHook(
			() => useConnectionEligibility({ viewerId: "viewer-a", pages: [page], sourceAgentId: "agent-a" }),
			{ wrapper: Wrapper },
		);
		expect(hook.result.current.data.size).toBe(0);
		expect(hook.result.current.isError).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("keeps loaded pages while new sender eligibility is pending and does not expose stale eligibility", async () => {
		const pages = [1, 2].map(
			(page): ConnectionListPage => ({
				data: [
					{
						connectionId: null,
						organizationId: null,
						createdAt: "2026-08-21T00:00:00.000Z",
						canStartCrossOwnerChat: false,
						peer: {
							id: `00000000-0000-4000-8000-00000000000${page}`,
							name: `Peer ${page}`,
							image: null,
							username: `peer-${page}`,
							displayUsername: `Peer ${page}`,
							public: true,
						},
					},
				],
				pagination: { page, pageSize: 24, hasMore: page === 1 },
			}),
		);
		fetchMock.mockImplementation((input, init) => {
			const url = String(input);
			if (url.endsWith("/eligibility")) {
				const body = JSON.parse(String(init?.body)) as { sourceAgentId: string; peerUserIds: string[] };
				if (body.sourceAgentId === "agent-b") return new Promise<Response>(() => undefined);
				return Promise.resolve(
					new Response(
						JSON.stringify({
							data: body.peerUserIds.map((peerUserId) => ({ peerUserId, canStartCrossOwnerChat: true })),
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					),
				);
			}
			const page = url.includes("page=2") ? pages[1] : pages[0];
			return Promise.resolve(
				new Response(JSON.stringify(page), { status: 200, headers: { "Content-Type": "application/json" } }),
			);
		});

		const hook = renderHook(
			({ sourceAgentId }) => {
				const connections = useConnections({ viewerId: "viewer-a", query: "" });
				const loadedPages = connections.data?.pages ?? [];
				const eligibility = useConnectionEligibility({
					viewerId: "viewer-a",
					pages: loadedPages,
					sourceAgentId,
				});
				return { connections, eligibility };
			},
			{ initialProps: { sourceAgentId: "agent-a" }, wrapper: Wrapper },
		);
		await waitFor(() => expect(hook.result.current.connections.isSuccess).toBe(true));
		await act(async () => {
			await hook.result.current.connections.fetchNextPage();
		});
		await waitFor(() => expect(hook.result.current.connections.data?.pages).toHaveLength(2));
		await waitFor(() => expect(hook.result.current.eligibility.data.size).toBe(2));
		const eligibilityBodies = fetchMock.mock.calls
			.filter(([input]) => String(input).endsWith("/eligibility"))
			.map(([, init]) => JSON.parse(String(init?.body)) as { peerUserIds: string[] });
		expect(eligibilityBodies.map((body) => body.peerUserIds)).toEqual([
			[pages[0].data[0].peer.id],
			[pages[1].data[0].peer.id],
		]);

		hook.rerender({ sourceAgentId: "agent-b" });
		expect(hook.result.current.connections.data?.pages).toHaveLength(2);
		expect(hook.result.current.eligibility.data.size).toBe(0);
		expect(hook.result.current.eligibility.isPending).toBe(true);
	});

	it("exposes an eligibility failure and can retry it without discarding connection data", async () => {
		const page: ConnectionListPage = {
			data: [
				{
					connectionId: null,
					organizationId: null,
					createdAt: "2026-08-21T00:00:00.000Z",
					canStartCrossOwnerChat: false,
					peer: {
						id: "00000000-0000-4000-8000-000000000001",
						name: "Peer",
						image: null,
						username: "peer",
						displayUsername: "Peer",
						public: true,
					},
				},
			],
			pagination: { page: 1, pageSize: 24, hasMore: false },
		};
		fetchMock.mockResolvedValueOnce(new Response("Eligibility failed", { status: 500 })).mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					data: [{ peerUserId: page.data[0].peer.id, canStartCrossOwnerChat: true }],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const hook = renderHook(
			() =>
				useConnectionEligibility({
					viewerId: "viewer-a",
					pages: [page],
					sourceAgentId: "agent-a",
				}),
			{ wrapper: Wrapper },
		);

		await waitFor(() => expect(hook.result.current.isError).toBe(true));
		expect(hook.result.current.data.size).toBe(0);
		expect(hook.result.current.error).toBeInstanceOf(Error);

		await act(async () => {
			await hook.result.current.refetch();
		});

		await waitFor(() => expect(hook.result.current.isError).toBe(false));
		expect(hook.result.current.data.get(page.data[0].peer.id)).toBe(true);
	});

	it("includes the viewer in request history keys", () => {
		expect(queryKeys.connectionRequests.list("incoming", "viewer-a")).not.toEqual(
			queryKeys.connectionRequests.list("incoming", "viewer-b"),
		);
	});
	it("isolates active requests from request history", () => {
		expect(queryKeys.connectionRequests.list("incoming", "viewer-a", "active")).not.toEqual(
			queryKeys.connectionRequests.list("incoming", "viewer-a", "all"),
		);
	});
});
