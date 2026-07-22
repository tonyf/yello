import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	useAcceptContactRequest,
	useAgentProfile,
	useAgents,
	useChatDetail,
	useChatS2Access,
	useChats,
	useCreateAgent,
	useMeScopes,
	useOrganizationDetails,
	useRejectContactRequest,
	useRemoveAgent,
	useSendChatMessage,
	useUpdateAgent,
	useUpdateChatReadCursor,
} from "@/lib/queries";

const authMocks = vi.hoisted(() => ({
	getFullOrganization: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
	acceptContactRequest: vi.fn(),
	rejectContactRequest: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api-client")>()),
	browserApi: apiMocks,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		organization: { getFullOrganization: authMocks.getFullOrganization },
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

function page(data: unknown[] = []) {
	return { data, pagination: { page: 1, pageSize: 20, total: data.length, totalPages: data.length ? 1 : 0 } };
}

afterEach(() => {
	fetchMock.mockReset();
	authMocks.getFullOrganization.mockReset();
	apiMocks.acceptContactRequest.mockReset();
	apiMocks.rejectContactRequest.mockReset();
});

describe("authenticated list queries", () => {
	test("serializes a managed participant as the chat sender", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ message: {}, append: {} }, 201));
		const { result } = renderHook(() => useSendChatMessage("chat-1"), { wrapper });

		await result.current.mutateAsync({
			content: "hello",
			clientMessageId: "message-1",
			senderUserId: "agent-1",
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/chats/chat-1/messages",
			expect.objectContaining({
				method: "POST",
				credentials: "include",
				body: JSON.stringify({ content: "hello", clientMessageId: "message-1", senderUserId: "agent-1" }),
				headers: expect.any(Headers),
			}),
		);
	});

	test("serializes the managed participant as the read-cursor reader", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ chatId: "chat-1", userId: "agent-1", lastReadSeqNum: 12 }));
		const { result } = renderHook(() => useUpdateChatReadCursor("chat-1"), { wrapper });

		await result.current.mutateAsync({ lastReadSeqNum: 12, readerUserId: "agent-1" });

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/chats/chat-1/read-cursor",
			expect.objectContaining({
				method: "PUT",
				credentials: "include",
				body: JSON.stringify({ lastReadSeqNum: 12, readerUserId: "agent-1" }),
				headers: expect.any(Headers),
			}),
		);
	});

	test("disabled agent and chat queries do not fetch", async () => {
		renderHook(
			() => {
				useAgents({ enabled: false });
				useChats("target-1", { enabled: false });
			},
			{ wrapper },
		);

		await Promise.resolve();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("default options preserve enabled dashboard behavior", async () => {
		fetchMock.mockResolvedValue(jsonResponse(page()));
		renderHook(
			() => {
				useAgents();
				useChats();
			},
			{ wrapper },
		);

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/chats?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
	});

	test("loads every page for collection-backed dashboard queries", async () => {
		fetchMock.mockImplementation(async (input) => {
			const url = new URL(String(input), "http://web.test");
			const pageNumber = Number(url.searchParams.get("page"));
			return jsonResponse({
				data: [{ id: `${url.pathname}-${pageNumber}` }],
				pagination: { page: pageNumber, pageSize: 100, total: 2, totalPages: 2 },
			});
		});
		const { result } = renderHook(() => useChats().data, { wrapper });

		await waitFor(() => expect(result.current).toHaveLength(2));
		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			"/api/chats?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			"/api/chats?pageSize=100&page=2",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
	});

	test("scopes viewer-dependent caches by viewer", async () => {
		fetchMock.mockResolvedValue(jsonResponse(page()));
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const scopedWrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);
		renderHook(
			() => {
				useAgentProfile("alice", "helper", { viewerId: "viewer-1" });
				useAgents({ viewerId: "viewer-1" });
				useChats("target-1", { viewerId: "viewer-1" });
			},
			{ wrapper: scopedWrapper },
		);

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		expect(queryClient.getQueryState(["profiles", "agent", "alice", "helper", "viewer", "viewer-1"])).toBeDefined();
		expect(queryClient.getQueryState(["agents", "list", "viewer", "viewer-1"])).toBeDefined();
		expect(queryClient.getQueryState(["chats", "list", "target-1", "viewer", "viewer-1"])).toBeDefined();
	});

	test("does not reuse chat metadata or S2 access when the viewer changes", async () => {
		let detailCalls = 0;
		let accessCalls = 0;
		fetchMock.mockImplementation(async (input) => {
			const url = String(input);
			if (url === "/api/chats/chat-1") {
				detailCalls += 1;
				return jsonResponse({ id: "chat-1", marker: detailCalls === 1 ? "viewer-a" : "viewer-b" });
			}
			if (url === "/api/chats/chat-1/s2-access") {
				accessCalls += 1;
				return jsonResponse({ token: accessCalls === 1 ? "viewer-a-token" : "viewer-b-token" });
			}
			throw new Error(`Unexpected request: ${url}`);
		});
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
		});
		const scopedWrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);
		const { result, rerender } = renderHook(
			({ viewerId }: { viewerId: string }) => ({
				access: useChatS2Access("chat-1", viewerId).data as { token: string } | undefined,
				detail: useChatDetail("chat-1", viewerId).data as
					| ({ marker: string } & Record<string, unknown>)
					| undefined,
			}),
			{ wrapper: scopedWrapper, initialProps: { viewerId: "viewer-a" } },
		);

		await waitFor(() => expect(result.current.access?.token).toBe("viewer-a-token"));
		expect(result.current.detail?.marker).toBe("viewer-a");

		rerender({ viewerId: "viewer-b" });
		expect(result.current.access).toBeUndefined();
		expect(result.current.detail).toBeUndefined();

		await waitFor(() => expect(result.current.access?.token).toBe("viewer-b-token"));
		expect(result.current.detail?.marker).toBe("viewer-b");
		// S2 access has gcTime: 0, so the old viewer token is removed as soon as that observer unmounts.
		expect(queryClient.getQueryData(["chats", "s2Access", "chat-1", "viewer", "viewer-a"])).toBeUndefined();
		expect(queryClient.getQueryData(["chats", "s2Access", "chat-1", "viewer", "viewer-b"])).toEqual({
			token: "viewer-b-token",
		});
	});

	test("does not expose scopes or organization details across A to pending to anonymous to B", async () => {
		const aScopes = {
			scopes: [
				{
					type: "organization",
					id: "org-a",
					slug: "acme",
					name: "Acme",
					logo: null,
					role: "owner",
					canManage: true,
					teams: [],
				},
			],
		};
		const bScopes = { scopes: [{ type: "personal" }] };
		const aOrganization = {
			id: "org-a",
			name: "Acme",
			slug: "acme",
			createdAt: "2026-01-01T00:00:00.000Z",
			members: [
				{
					id: "member-secret",
					userId: "viewer-a",
					role: "owner",
					createdAt: "2026-01-01T00:00:00.000Z",
					user: { id: "viewer-a", name: "Alice", email: "alice-private@example.com" },
				},
			],
			invitations: [
				{
					id: "invitation-secret",
					email: "invite-private@example.com",
					role: "owner",
					expiresAt: "2026-08-01T00:00:00.000Z",
				},
			],
		};
		const bOrganization = {
			...aOrganization,
			members: [],
			invitations: [],
		};
		fetchMock.mockResolvedValueOnce(jsonResponse(aScopes));
		authMocks.getFullOrganization.mockResolvedValueOnce({ data: aOrganization, error: null });
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
		});
		const scopedWrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		);
		const { result, rerender } = renderHook(
			({ viewerId, orgEnabled }: { viewerId?: string; orgEnabled: boolean }) => ({
				scopes: useMeScopes(viewerId).data,
				organization: useOrganizationDetails("acme", viewerId, orgEnabled).data,
			}),
			{
				wrapper: scopedWrapper,
				initialProps: { viewerId: "viewer-a" as string | undefined, orgEnabled: true },
			},
		);

		await waitFor(() => expect(result.current.organization?.invitations).toHaveLength(1));
		expect(result.current.scopes).toEqual(aScopes);

		// Session pending: neither authenticated query may reuse viewer A's data.
		rerender({ viewerId: undefined, orgEnabled: false });
		expect(result.current.scopes).toBeUndefined();
		expect(result.current.organization).toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(authMocks.getFullOrganization).toHaveBeenCalledTimes(1);

		// Resolved anonymous has the same disabled, non-sensitive partition.
		rerender({ viewerId: undefined, orgEnabled: true });
		expect(result.current.scopes).toBeUndefined();
		expect(result.current.organization).toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(authMocks.getFullOrganization).toHaveBeenCalledTimes(1);

		fetchMock.mockResolvedValueOnce(jsonResponse(bScopes));
		authMocks.getFullOrganization.mockResolvedValueOnce({ data: bOrganization, error: null });
		rerender({ viewerId: "viewer-b", orgEnabled: true });

		await waitFor(() => expect(result.current.organization).toEqual(bOrganization));
		expect(result.current.scopes).toEqual(bScopes);
		expect(result.current.organization?.members).toEqual([]);
		expect(result.current.organization?.invitations).toEqual([]);
	});

	test.each([
		["agents", () => useAgents(), "/api/agents?pageSize=100&page=1"],
		["chats", () => useChats("target-1"), "/api/chats?targetUserId=target-1&pageSize=100&page=1"],
	] as const)("surfaces %s HTTP errors", async (_name, useHook, expectedUrl) => {
		fetchMock.mockResolvedValue(jsonResponse({ error: "Access denied" }, 403));
		const { result } = renderHook(() => useHook().error, { wrapper });

		await waitFor(() => expect(result.current).toEqual(new Error("Access denied")));
		expect(fetchMock).toHaveBeenCalledWith(
			expectedUrl,
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
	});

	test.each([
		["agents", () => useAgents(), "Invalid agents response"],
		["chats", () => useChats("target-1"), "Invalid chats response"],
	] as const)("rejects malformed successful %s responses", async (_name, useHook, message) => {
		fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
		const { result } = renderHook(() => useHook().error, { wrapper });

		await waitFor(() => expect(result.current).toEqual(new Error(message)));
	});
});

describe("mutation cache invalidation", () => {
	test("contact relationship decisions invalidate every cached chat detail", async () => {
		apiMocks.acceptContactRequest.mockResolvedValue({ id: "request-1", status: "accepted" });
		apiMocks.rejectContactRequest.mockResolvedValue({ id: "request-2", status: "rejected" });
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
		const { result } = renderHook(
			() => ({
				accept: useAcceptContactRequest(),
				reject: useRejectContactRequest(),
			}),
			{ wrapper: wrapperFor(queryClient) },
		);

		await result.current.accept.mutateAsync({ requestId: "request-1" });
		await result.current.reject.mutateAsync("request-2");

		expect(
			invalidateQueries.mock.calls.filter(([filters]) => {
				const queryKey = filters?.queryKey;
				return Array.isArray(queryKey) && queryKey[0] === "chats" && queryKey[1] === "detail";
			}),
		).toHaveLength(2);
	});

	test("agent create, update, and removal invalidate owner-agent selector inventories", async () => {
		fetchMock
			.mockResolvedValueOnce(jsonResponse({ userId: "agent-1" }, 201))
			.mockResolvedValueOnce(jsonResponse({ userId: "agent-1" }))
			.mockResolvedValueOnce(jsonResponse({ userId: "agent-1", deleted: true }));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
		const { result } = renderHook(
			() => ({
				create: useCreateAgent(),
				update: useUpdateAgent(),
				remove: useRemoveAgent(),
			}),
			{ wrapper: wrapperFor(queryClient) },
		);

		await result.current.create.mutateAsync({ agentName: "Helper", owner: { type: "user" } });
		await result.current.update.mutateAsync({ userId: "agent-1", patch: { name: "Updated Helper" } });
		await result.current.remove.mutateAsync("agent-1");

		expect(
			invalidateQueries.mock.calls.filter(([filters]) => {
				const queryKey = filters?.queryKey;
				return Array.isArray(queryKey) && queryKey[0] === "discovery" && queryKey[1] === "owner-agents";
			}),
		).toHaveLength(3);
	});
});
