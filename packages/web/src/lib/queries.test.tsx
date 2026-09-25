import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { authClient } from "@/lib/auth-client";
import { useConnectionRequestTarget, useConnections, useUpdateConnectionPreference } from "@/lib/discovery-queries";
import {
	queryKeys,
	useAcceptConnectionRequest,
	useActivateAgentAuthRequest,
	useApproveAgentCapabilities,
	useBindPersistentAgentAuthRequest,
	useBillingStatus,
	useChatGrants,
	useChatPermissionRequests,
	useChatPolicy,
	useChats,
	useConnectionRequests,
	useCreatePersistentAgent,
	useDenyAgentAuthRequest,
	useOrganizationCreationAccess,
	useOwnedAgents,
	usePendingAgentAuth,
	useRejectConnectionRequest,
} from "@/lib/queries";

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		agent: { approveCapability: vi.fn() },
		organization: {
			getFullOrganization: vi.fn(),
			list: vi.fn(),
			listMembers: vi.fn(),
			listTeams: vi.fn(),
		},
	},
}));

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

vi.stubGlobal("fetch", fetchMock);

function wrapper({ children }: { children: ReactNode }) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function wrapperFor(queryClient: QueryClient) {
	return function QueryWrapper({ children }: { children: ReactNode }) {
		return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
	};
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

afterEach(() => {
	fetchMock.mockReset();
	vi.mocked(authClient.agent.approveCapability).mockReset();
	vi.useRealTimers();
});

describe("current API queries", () => {
	test("billing usage is isolated by viewer and scope, and rejects a response from the wrong customer", async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

		const body = {
			configured: true,
			available: true,
			customerId: "viewer-1",
			publicAgents: { used: 1, limit: 1, unlimited: false },
		};

		fetchMock.mockResolvedValue(jsonResponse(body));

		const { result, rerender } = renderHook(({ organizationId }) => useBillingStatus("viewer-1", organizationId), {
			wrapper: wrapperFor(qc),
			initialProps: { organizationId: null as string | null },
		});

		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/billing/status");
		expect(result.current.data?.publicAgents.used).toBe(1);
		rerender({ organizationId: "org-1" });
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(result.current.data).toBeUndefined();
		expect(qc.getQueryData(queryKeys.billing.status("viewer-1", null))).toEqual(body);
		expect(qc.getQueryData(queryKeys.billing.status("viewer-2", null))).toBeUndefined();
	});

	test("organization creation access uses the personal endpoint and preserves unavailable status", async () => {
		const body = { configured: true, available: false, allowed: false, requiredPlanId: "org" };
		fetchMock.mockResolvedValue(jsonResponse(body));
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const { result } = renderHook(() => useOrganizationCreationAccess("viewer-1"), { wrapper: wrapperFor(qc) });
		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/billing/organization-creation");
		expect(result.current.data).toEqual(body);
		expect(qc.getQueryData(queryKeys.billing.organizationCreation("viewer-1"))).toEqual(body);
	});

	test("creating an agent invalidates billing usage", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ id: "new-agent" }, 201));
		const qc = new QueryClient();
		const invalidated = vi.spyOn(qc, "invalidateQueries");
		const { result } = renderHook(() => useCreatePersistentAgent(), { wrapper: wrapperFor(qc) });
		await act(async () => {
			await result.current.mutateAsync({ name: "Agent", username: "agent", visibility: "public" });
		});
		expect(invalidated).toHaveBeenCalledWith({ queryKey: queryKeys.billing.all() });
	});

	test("a grants 404 removes the stale chat and refreshes owner inventories without retries", async () => {
		const qc = new QueryClient();
		const listKey = [...queryKeys.chats.list(), "viewer", "owner"];
		qc.setQueryData(listKey, [{ id: "deleted" }, { id: "retained" }]);
		qc.setQueryData(queryKeys.chats.detail("deleted", "owner"), { id: "deleted" });
		qc.setQueryData(queryKeys.agents.list(), []);
		fetchMock.mockResolvedValue(jsonResponse({ error: "Chat not found" }, 404));
		const { result } = renderHook(() => useChatGrants("deleted"), { wrapper: wrapperFor(qc) });
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(qc.getQueryData(listKey)).toEqual([{ id: "retained" }]);
		expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true);
		expect(qc.getQueryData(queryKeys.chats.detail("deleted", "owner"))).toBeUndefined();
		expect(qc.getQueryState(queryKeys.agents.list())?.isInvalidated).toBe(true);
		vi.useFakeTimers();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(120_000);
		});
		expect(fetchMock).toHaveBeenCalledOnce();
		qc.clear();
	});

	test("a temporary grants failure retains the chat and retries successfully", async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
		qc.setQueryData(queryKeys.chats.list(), [{ id: "retained" }]);
		fetchMock
			.mockResolvedValueOnce(jsonResponse({ error: "Temporary failure" }, 503))
			.mockResolvedValueOnce(jsonResponse({ data: [] }));
		const { result } = renderHook(() => useChatGrants("retained"), { wrapper: wrapperFor(qc) });
		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(qc.getQueryData(queryKeys.chats.list())).toEqual([{ id: "retained" }]);
		expect(qc.getQueryState(queryKeys.chats.list())?.isInvalidated).toBe(false);
		qc.clear();
	});

	test("a sender policy 404 does not evict an otherwise accessible chat", async () => {
		const qc = new QueryClient();
		qc.setQueryData(queryKeys.chats.list(), [{ id: "retained" }]);
		fetchMock.mockResolvedValue(jsonResponse({ error: "Chat policy not found" }, 404));
		const { result } = renderHook(() => useChatPolicy("retained", "other-sender"), { wrapper: wrapperFor(qc) });
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(qc.getQueryData(queryKeys.chats.list())).toEqual([{ id: "retained" }]);
		qc.clear();
	});

	test("loads all three sharing resources through the expected authenticated endpoints", async () => {
		fetchMock.mockImplementation(async (input) =>
			jsonResponse(String(input).endsWith("/policies/sender") ? { policy: null, modes: {} } : { data: [] }),
		);

		const { result } = renderHook(
			() => ({
				policy: useChatPolicy("chat", "sender"),
				requests: useChatPermissionRequests("chat"),
				grants: useChatGrants("chat"),
			}),
			{ wrapper },
		);

		await waitFor(() => expect(Object.values(result.current).every((query) => query.isSuccess)).toBe(true));

		for (const path of ["policies/sender", "permission-requests", "grants"]) {
			expect(fetchMock).toHaveBeenCalledWith(
				`/api/chats/chat/${path}`,
				expect.objectContaining({
					method: "GET",
					credentials: "include",
				}),
			);
		}
	});

	test("disabled owned-agent and chat queries make no request", async () => {
		renderHook(
			() => {
				useOwnedAgents("viewer-1", { enabled: false });
				useChats(undefined, { enabled: false });
			},
			{ wrapper },
		);

		await Promise.resolve();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("loads the owner inventory in pages and partitions it by viewer", async () => {
		const page = (agentId: string, number: number, hasMore: boolean) =>
			jsonResponse({
				agents: [{ agentId, name: "Scout", username: "scout", description: null, image: null }],
				pagination: { page: number, pageSize: 50, hasMore },
			});

		fetchMock.mockResolvedValueOnce(page("agent-1", 1, true)).mockResolvedValueOnce(page("agent-2", 2, false));
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

		const { result } = renderHook(() => useOwnedAgents("viewer-1"), {
			wrapper: wrapperFor(queryClient),
		});

		await waitFor(() => expect(result.current.data?.map((agent) => agent.agentId)).toEqual(["agent-1"]));
		expect(result.current.hasNextPage).toBe(true);
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents?page=1&pageSize=50",
			expect.objectContaining({ method: "GET", credentials: "include" }),
		);
		await act(() => result.current.fetchNextPage());
		await waitFor(() => expect(result.current.data?.map((agent) => agent.agentId)).toEqual(["agent-1", "agent-2"]));
		expect(result.current.hasNextPage).toBe(false);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/agents?page=2&pageSize=50", expect.anything());
		expect(
			queryClient.getQueryState(["agents", "list", "viewer", "viewer-1", { search: "", kind: undefined }]),
		).toBeDefined();
	});

	test("does not reuse or show an owned-agent inventory after the viewer changes", async () => {
		const page = (agentId: string) =>
			jsonResponse({ agents: [{ agentId }], pagination: { page: 1, pageSize: 50, hasMore: false } });

		let resolveSecond: (response: Response) => void = () => {};

		fetchMock
			.mockResolvedValueOnce(page("agent-a"))
			.mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)));
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

		const { result, rerender } = renderHook(({ viewerId }) => useOwnedAgents(viewerId), {
			initialProps: { viewerId: "viewer-a" },
			wrapper: wrapperFor(queryClient),
		});

		await waitFor(() => expect(result.current.data?.[0]?.agentId).toBe("agent-a"));
		rerender({ viewerId: "viewer-b" });
		// The previous viewer's agents are never a placeholder for the next viewer.
		expect(result.current.data).toBeUndefined();
		resolveSecond(page("agent-b"));

		await waitFor(() => expect(result.current.data?.[0]?.agentId).toBe("agent-b"));
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test("keeps the same viewer's results on screen while a new search loads", async () => {
		const page = (agentId: string) =>
			jsonResponse({ agents: [{ agentId }], pagination: { page: 1, pageSize: 50, hasMore: false } });

		fetchMock.mockResolvedValueOnce(page("agent-a")).mockResolvedValueOnce(page("agent-b"));

		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

		const { result, rerender } = renderHook(({ search }) => useOwnedAgents("viewer", { search }), {
			initialProps: { search: "" },
			wrapper: wrapperFor(queryClient),
		});

		await waitFor(() => expect(result.current.data?.[0]?.agentId).toBe("agent-a"));
		rerender({ search: "scout" });
		expect(result.current.data?.[0]?.agentId).toBe("agent-a");
		await waitFor(() => expect(result.current.data?.[0]?.agentId).toBe("agent-b"));
		expect(fetchMock).toHaveBeenLastCalledWith("/api/agents?page=1&pageSize=50&search=scout", expect.anything());
	});

	test("collects every chat page through RPC", async () => {
		fetchMock
			.mockResolvedValueOnce(
				jsonResponse({ data: [{ id: "chat-1" }], pagination: { page: 1, pageSize: 100, hasMore: true } }),
			)
			.mockResolvedValueOnce(
				jsonResponse({ data: [{ id: "chat-2" }], pagination: { page: 2, pageSize: 100, hasMore: false } }),
			);
		const { result } = renderHook(() => useChats(), { wrapper });

		await waitFor(() => expect(result.current.data?.map((chat) => chat.id)).toEqual(["chat-1", "chat-2"]));
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			"/api/chats?pageSize=100&page=2",
			expect.objectContaining({ method: "GET", credentials: "include" }),
		);
	});

	test("scopes chat pages to a selected connection", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({ data: [{ id: "chat-1" }], pagination: { page: 1, pageSize: 100, hasMore: false } }),
		);
		const peerUserId = "00000000-0000-4000-8000-000000000002";
		const { result } = renderHook(() => useChats(undefined, { peerUserId }), { wrapper });

		await waitFor(() => expect(result.current.data?.map((chat) => chat.id)).toEqual(["chat-1"]));
		expect(fetchMock).toHaveBeenCalledWith(
			`/api/chats?pageSize=100&page=1&peerUserId=${peerUserId}`,
			expect.objectContaining({ method: "GET", credentials: "include" }),
		);
	});

	test("loads pending device approval details through the human API", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({
				agentId: "00000000-0000-4000-8000-000000000001",
				name: "Local Runtime",
				status: "pending",
				mode: "delegated",
				capabilities: ["chats:list"],
				expiresAt: "2026-08-26T12:10:00.000Z",
			}),
		);
		const { result } = renderHook(() => usePendingAgentAuth("agent-1", "ABCD-1234"), { wrapper });

		await waitFor(() => expect(result.current.data?.name).toBe("Local Runtime"));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents/agent-1/pending-approval?code=ABCD-1234",
			expect.objectContaining({ method: "GET", credentials: "include" }),
		);
	});

	test("activates an ephemeral profile through the application API", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ id: "profile-1", kind: "ephemeral" }, 201));
		const { result } = renderHook(() => useActivateAgentAuthRequest(), { wrapper });

		await act(async () => {
			await result.current.mutateAsync({
				agentId: "00000000-0000-4000-8000-000000000001",
				userCode: "ABCD-1234",
				username: "research-helper",
				isPublic: false,
			});
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents/ephemeral",
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({
					agentId: "00000000-0000-4000-8000-000000000001",
					userCode: "ABCD-1234",
					username: "research-helper",
					isPublic: false,
				}),
			}),
		);
	});

	test("preserves the fresh-session error code from persistent binding", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ error: "fresh_session_required", message: "Sign in again." }, 403));
		const { result } = renderHook(() => useBindPersistentAgentAuthRequest(), { wrapper });
		await act(async () => {
			await expect(
				result.current.mutateAsync({ profile: "friends", agentId: "agent-1", userCode: "ABCD-1234" }),
			).rejects.toMatchObject({
				name: "AgentApprovalError",
				code: "fresh_session_required",
				message: "Sign in again.",
			});
		});
	});

	test("preserves Agent Auth's error field for capability approval", async () => {
		vi.mocked(authClient.agent.approveCapability).mockResolvedValue({
			data: null,
			error: { status: 403, statusText: "Forbidden", error: "fresh_session_required", message: "Sign in again." },
		});
		const { result } = renderHook(() => useApproveAgentCapabilities(), { wrapper });
		await act(async () => {
			await expect(
				result.current.mutateAsync({
					agentId: "agent-1",
					userCode: "ABCD-1234",
					capabilities: ["profile:publish"],
				}),
			).rejects.toMatchObject({
				name: "AgentApprovalError",
				code: "fresh_session_required",
				message: "Sign in again.",
			});
		});
	});

	test("denies a runtime through the code-verifying human endpoint", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ agentId: "00000000-0000-4000-8000-000000000001", status: "denied" }));
		const { result } = renderHook(() => useDenyAgentAuthRequest(), { wrapper });

		await act(async () => {
			await result.current.mutateAsync({
				agentId: "00000000-0000-4000-8000-000000000001",
				userCode: "ABCD-1234",
			});
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents/ephemeral/deny",
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({
					agentId: "00000000-0000-4000-8000-000000000001",
					userCode: "ABCD-1234",
				}),
			}),
		);
	});

	test("collects every page of a connection-request direction", async () => {
		fetchMock
			.mockResolvedValueOnce(
				jsonResponse({
					data: [{ id: "request-1" }],
					pagination: { page: 1, pageSize: 100, hasMore: true },
				}),
			)
			.mockResolvedValueOnce(
				jsonResponse({
					data: [{ id: "request-2" }],
					pagination: { page: 2, pageSize: 100, hasMore: false },
				}),
			);
		const { result } = renderHook(() => useConnectionRequests("incoming", "viewer-1"), { wrapper });

		await waitFor(() =>
			expect(result.current.data?.map((request) => request.id)).toEqual(["request-1", "request-2"]),
		);
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			"/api/connections/requests?direction=incoming&scope=all&page=2&pageSize=100",
			expect.objectContaining({ method: "GET", credentials: "include" }),
		);
	});

	test("requests only active connection requests when scoped to the hub", async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				data: [],
				pagination: { page: 1, pageSize: 100, hasMore: false },
			}),
		);
		const { result } = renderHook(() => useConnectionRequests("outgoing", "viewer-1", "active"), { wrapper });

		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/connections/requests?direction=outgoing&scope=active&page=1&pageSize=100",
			expect.objectContaining({ method: "GET", credentials: "include" }),
		);
	});

	test("keeps existing connections visible while a normalized search loads", async () => {
		let resolveSearch: (response: Response) => void = () => undefined;

		const searchResponse = new Promise<Response>((resolve) => {
			resolveSearch = resolve;
		});

		fetchMock
			.mockResolvedValueOnce(
				jsonResponse({
					data: [{ peer: { id: "alice" } }],
					pagination: { page: 1, pageSize: 24, hasMore: false },
				}),
			)
			.mockReturnValueOnce(searchResponse);

		const { result, rerender } = renderHook(({ query }) => useConnections({ viewerId: "viewer-1", query }), {
			initialProps: { query: "" },
			wrapper,
		});

		await waitFor(() => expect(result.current.data?.pages[0]?.data[0]?.peer.id).toBe("alice"));
		rerender({ query: "  BOB  " });

		await waitFor(() => expect(result.current.isPlaceholderData).toBe(true));
		expect(result.current.data?.pages[0]?.data[0]?.peer.id).toBe("alice");
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			"/api/connections?q=bob&page=1&pageSize=24",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				signal: expect.any(AbortSignal),
			}),
		);

		resolveSearch(
			jsonResponse({
				data: [{ peer: { id: "bob" } }],
				pagination: { page: 1, pageSize: 24, hasMore: false },
			}),
		);
		await waitFor(() => expect(result.current.data?.pages[0]?.data[0]?.peer.id).toBe("bob"));
	});

	test("does not show connections cached for another organization", async () => {
		fetchMock
			.mockResolvedValueOnce(
				jsonResponse({
					data: [{ peer: { id: "org-a-peer" } }],
					pagination: { page: 1, pageSize: 24, hasMore: false },
				}),
			)
			.mockReturnValueOnce(new Promise<Response>(() => undefined));

		const { result, rerender } = renderHook(
			({ activeOrganizationId }) => useConnections({ activeOrganizationId, viewerId: "viewer-1", query: "" }),
			{ initialProps: { activeOrganizationId: "org-a" }, wrapper },
		);

		await waitFor(() => expect(result.current.data?.pages[0]?.data[0]?.peer.id).toBe("org-a-peer"));
		rerender({ activeOrganizationId: "org-b" });

		await waitFor(() => expect(result.current.isPending).toBe(true));
		expect(result.current.data).toBeUndefined();
	});

	test("does not show connections cached for another viewer", async () => {
		fetchMock
			.mockResolvedValueOnce(
				jsonResponse({
					data: [{ peer: { id: "viewer-a-peer" } }],
					pagination: { page: 1, pageSize: 24, hasMore: false },
				}),
			)
			.mockReturnValueOnce(new Promise<Response>(() => undefined));

		const { result, rerender } = renderHook(
			({ viewerId }) => useConnections({ activeOrganizationId: null, viewerId, query: "" }),
			{ initialProps: { viewerId: "viewer-a" }, wrapper },
		);

		await waitFor(() => expect(result.current.data?.pages[0]?.data[0]?.peer.id).toBe("viewer-a-peer"));
		rerender({ viewerId: "viewer-b" });

		await waitFor(() => expect(result.current.isPending).toBe(true));
		expect(result.current.data).toBeUndefined();
	});

	test("looks up prospective connection targets through the purpose-specific endpoint", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({
				profile: {
					userId: "00000000-0000-4000-8000-000000000002",
					name: "Alice",
					username: "alice",
					image: null,
				},
			}),
		);

		const { result } = renderHook(() => useConnectionRequestTarget({ username: "  ALICE  ", viewerId: "viewer-1" }), {
			wrapper,
		});

		await waitFor(() => expect(result.current.data?.profile.username).toBe("alice"));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/connections/requests/lookup/alice",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				signal: expect.any(AbortSignal),
			}),
		);
	});
});

describe("relationship cache invalidation", () => {
	test("preference updates replace preferences and evict inactive derived chat policies", async () => {
		const viewerId = "viewer-1";
		const peerUserId = "00000000-0000-4000-8000-000000000002";
		const policy = { version: 1 as const, rules: { communication: { pii: { modes: { email: "allow" as const } } } } };
		const preference = { peerUserId, tags: [], policy };
		fetchMock.mockResolvedValueOnce(jsonResponse(preference));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const preferenceKey = queryKeys.connections.preference(viewerId, peerUserId);
		const firstPolicyKey = queryKeys.chats.policy("chat-1", "agent-1");
		const secondPolicyKey = queryKeys.chats.policy("chat-2", "agent-2");
		queryClient.setQueryData(preferenceKey, { pii: {}, topics: [] });
		queryClient.setQueryData(firstPolicyKey, { pii: {}, topics: [] });
		queryClient.setQueryData(secondPolicyKey, { pii: {}, topics: [] });
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

		const { result } = renderHook(() => useUpdateConnectionPreference({ peerUserId, viewerId }), {
			wrapper: wrapperFor(queryClient),
		});

		await act(() => result.current.mutateAsync(policy));

		expect(queryClient.getQueryData(preferenceKey)).toEqual(preference);
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.chats.policies() });
		expect(queryClient.getQueryState(firstPolicyKey)).toBeUndefined();
		expect(queryClient.getQueryState(secondPolicyKey)).toBeUndefined();
	});

	test("request decisions invalidate connection lists, sender eligibility, and chat detail caches", async () => {
		fetchMock
			.mockResolvedValueOnce(jsonResponse({ id: "request-1", status: "accepted" }))
			.mockResolvedValueOnce(jsonResponse({ id: "request-2", status: "rejected" }));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const acceptOrder: string[] = [];
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
		invalidateQueries.mockImplementation(async (filters) => {
			acceptOrder.push(filters?.queryKey?.join("/") ?? "");
		});

		const { result } = renderHook(
			() => ({
				accept: useAcceptConnectionRequest({
					onConnectionsRefreshed: () => {
						acceptOrder.push("select-accepted-person");
					},
				}),
				reject: useRejectConnectionRequest(),
			}),
			{ wrapper: wrapperFor(queryClient) },
		);

		await result.current.accept.mutateAsync({ requestId: "request-1" });
		expect(acceptOrder.slice(0, 4)).toEqual([
			"connections/list",
			"connections/eligibility",
			"select-accepted-person",
			"connectionRequests/list",
		]);
		await result.current.reject.mutateAsync("request-2");

		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			"/api/connections/requests/request-1",
			expect.objectContaining({
				method: "PATCH",
				body: JSON.stringify({ action: "accept" }),
			}),
		);
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			"/api/connections/requests/request-2",
			expect.objectContaining({
				method: "PATCH",
				body: JSON.stringify({ action: "reject" }),
			}),
		);
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["connections", "list"] });
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["connections", "eligibility"] });
		expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["chats", "detail"] });
	});
	test("warm permission caches stop retries and polling after a chat becomes unavailable", async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
		const listKey = [...queryKeys.chats.list(), "viewer", "owner"];
		qc.setQueryData(listKey, [{ id: "lost" }, { id: "retained" }]);
		qc.setQueryData(queryKeys.chats.detail("lost", "owner"), { id: "lost" });
		fetchMock.mockImplementation(async (input) =>
			jsonResponse(String(input).includes("/policies/") ? { policy: null, modes: {} } : { data: [] }),
		);

		const { result, unmount } = renderHook(
			() => ({
				grants: useChatGrants("lost"),
				requests: useChatPermissionRequests("lost"),
				policy: useChatPolicy("lost", "sender"),
			}),
			{ wrapper: wrapperFor(qc) },
		);

		await waitFor(() => expect(Object.values(result.current).every((q) => q.isSuccess)).toBe(true));
		expect(fetchMock).toHaveBeenCalledTimes(3);
		fetchMock.mockImplementation(async () => jsonResponse({ error: "Chat unavailable" }, 404));
		await act(async () => {
			await Promise.all(Object.values(result.current).map((q) => q.refetch()));
		});
		await waitFor(() => expect(Object.values(result.current).every((q) => q.isError)).toBe(true));
		expect(fetchMock).toHaveBeenCalledTimes(6);
		expect(qc.getQueryData(listKey)).toEqual([{ id: "retained" }]);
		expect(qc.getQueryData(queryKeys.chats.detail("lost", "owner"))).toBeUndefined();
		vi.useFakeTimers();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(120_000);
		});
		expect(fetchMock).toHaveBeenCalledTimes(6);
		unmount();
		qc.clear();
	});

	test("a forbidden sender policy can recover without evicting the accessible chat", async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
		qc.setQueryData(queryKeys.chats.list(), [{ id: "retained" }]);
		fetchMock
			.mockResolvedValueOnce(jsonResponse({ error: "Forbidden sender" }, 403))
			.mockResolvedValueOnce(jsonResponse({ policy: null, modes: {} }));
		const { result, unmount } = renderHook(() => useChatPolicy("retained", "sender"), { wrapper: wrapperFor(qc) });
		await waitFor(() => expect(result.current.isSuccess).toBe(true));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(qc.getQueryData(queryKeys.chats.list())).toEqual([{ id: "retained" }]);
		expect(qc.getQueryState(queryKeys.chats.list())?.isInvalidated).toBe(false);
		unmount();
		qc.clear();
	});
});
