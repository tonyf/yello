import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	useAcceptContactRequest,
	useAgentProfile,
	useAgents,
	useChats,
	useMeScopes,
	useOrganizationDetails,
	usePendingAgentAuth,
	useRejectContactRequest,
	useRemoveAgent,
	useRemoveUserAvatar,
	useUpdateAgent,
	useUploadUserAvatar,
} from "@/lib/queries";

const authMocks = vi.hoisted(() => ({
	getFullOrganization: vi.fn(),
	list: vi.fn(),
	listMembers: vi.fn(),
	listTeams: vi.fn(),
	notify: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
	acceptContactRequest: vi.fn(),
	listChats: vi.fn(),
	rejectContactRequest: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api-client")>()),
	browserApi: apiMocks,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		organization: {
			getFullOrganization: authMocks.getFullOrganization,
			list: authMocks.list,
			listMembers: authMocks.listMembers,
			listTeams: authMocks.listTeams,
		},
		$store: { notify: authMocks.notify },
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
	authMocks.list.mockReset();
	authMocks.listMembers.mockReset();
	authMocks.listTeams.mockReset();
	authMocks.notify.mockReset();
	apiMocks.acceptContactRequest.mockReset();
	apiMocks.listChats.mockReset();
	apiMocks.rejectContactRequest.mockReset();
});

describe("authenticated list queries", () => {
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
		apiMocks.listChats.mockResolvedValue([]);
		renderHook(
			() => {
				useAgents();
				useChats();
			},
			{ wrapper },
		);

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
		expect(apiMocks.listChats).toHaveBeenCalledTimes(1);
	});

	test("loads pending device approval details through the human-authenticated API", async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({
				name: "Local Runtime",
				status: "pending",
				mode: "delegated",
				agent_capability_grants: [{ capability: "chats:list", status: "pending" }],
			}),
		);
		const { result } = renderHook(() => usePendingAgentAuth("agent-1", "ABCD-1234"), { wrapper });

		await waitFor(() => expect(result.current.data?.name).toBe("Local Runtime"));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents/agent-1/pending-approval?code=ABCD-1234",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
	});

	test("uses the shared client's complete chat collection", async () => {
		apiMocks.listChats.mockResolvedValue([{ id: "chat-1" }, { id: "chat-2" }]);
		const { result } = renderHook(() => useChats().data, { wrapper });

		await waitFor(() => expect(result.current).toHaveLength(2));
		expect(apiMocks.listChats).toHaveBeenCalledTimes(1);
	});

	test("scopes viewer-dependent caches by viewer", async () => {
		fetchMock.mockResolvedValue(jsonResponse(page()));
		apiMocks.listChats.mockResolvedValue([]);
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

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(queryClient.getQueryState(["profiles", "agent", "alice", "helper", "viewer", "viewer-1"])).toBeDefined();
		expect(queryClient.getQueryState(["agents", "list", "viewer", "viewer-1"])).toBeDefined();
		expect(queryClient.getQueryState(["chats", "list", "target-1", "viewer", "viewer-1"])).toBeDefined();
	});

	test("does not expose scopes or organization details across A to pending to anonymous to B", async () => {
		const aScopes = {
			scopes: [
				{ type: "personal" },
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
		// Scopes are composed from the RESTful organization endpoints, not a fetch.
		authMocks.list.mockResolvedValueOnce({
			data: [{ id: "org-a", slug: "acme", name: "Acme", logo: null }],
			error: null,
		});
		authMocks.listMembers.mockResolvedValueOnce({ data: { members: [{ userId: "viewer-a", role: "owner" }] } });
		authMocks.listTeams.mockResolvedValueOnce({ data: [] });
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
		expect(authMocks.list).toHaveBeenCalledTimes(1);
		expect(authMocks.getFullOrganization).toHaveBeenCalledTimes(1);

		// Resolved anonymous has the same disabled, non-sensitive partition.
		rerender({ viewerId: undefined, orgEnabled: true });
		expect(result.current.scopes).toBeUndefined();
		expect(result.current.organization).toBeUndefined();
		expect(authMocks.list).toHaveBeenCalledTimes(1);
		expect(authMocks.getFullOrganization).toHaveBeenCalledTimes(1);

		authMocks.list.mockResolvedValueOnce({ data: [], error: null });
		authMocks.getFullOrganization.mockResolvedValueOnce({ data: bOrganization, error: null });
		rerender({ viewerId: "viewer-b", orgEnabled: true });

		await waitFor(() => expect(result.current.organization).toEqual(bOrganization));
		expect(result.current.scopes).toEqual(bScopes);
		expect(result.current.organization?.members).toEqual([]);
		expect(result.current.organization?.invitations).toEqual([]);
	});

	test("surfaces agent HTTP errors", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ error: "Access denied" }, 403));
		const { result } = renderHook(() => useAgents().error, { wrapper });

		await waitFor(() => expect(result.current).toEqual(new Error("Access denied")));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/agents?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
	});

	test("surfaces shared chat client errors", async () => {
		apiMocks.listChats.mockRejectedValue(new Error("Access denied"));
		const { result } = renderHook(() => useChats("target-1").error, { wrapper });
		await waitFor(() => expect(result.current).toEqual(new Error("Access denied")));
	});

	test("rejects malformed successful agent responses", async () => {
		fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
		const { result } = renderHook(() => useAgents().error, { wrapper });

		await waitFor(() => expect(result.current).toEqual(new Error("Invalid agents response")));
	});
});

describe("mutation cache invalidation", () => {
	test("person avatar changes refresh the reactive session only after success", async () => {
		fetchMock
			.mockResolvedValueOnce(jsonResponse({ image: "https://example.test/new-avatar.webp" }))
			.mockResolvedValueOnce(new Response(null, { status: 204 }))
			.mockResolvedValueOnce(jsonResponse({ error: "Upload rejected" }, 400));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const { result } = renderHook(
			() => ({
				upload: useUploadUserAvatar(),
				remove: useRemoveUserAvatar(),
			}),
			{ wrapper: wrapperFor(queryClient) },
		);

		await result.current.upload.mutateAsync(new Blob(["avatar"], { type: "image/png" }));
		await result.current.remove.mutateAsync();

		expect(authMocks.notify).toHaveBeenCalledTimes(2);
		expect(authMocks.notify).toHaveBeenNthCalledWith(1, "$sessionSignal");
		expect(authMocks.notify).toHaveBeenNthCalledWith(2, "$sessionSignal");

		await expect(result.current.upload.mutateAsync(new Blob(["invalid"]))).rejects.toThrow("Upload rejected");
		expect(authMocks.notify).toHaveBeenCalledTimes(2);
	});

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

	test("agent update and removal invalidate owner-agent selector inventories", async () => {
		fetchMock
			.mockResolvedValueOnce(jsonResponse({ userId: "agent-1" }))
			.mockResolvedValueOnce(jsonResponse({ userId: "agent-1", deleted: true }));
		const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
		const { result } = renderHook(
			() => ({
				update: useUpdateAgent(),
				remove: useRemoveAgent(),
			}),
			{ wrapper: wrapperFor(queryClient) },
		);

		await result.current.update.mutateAsync({
			agentId: "agent-1",
			patch: { description: "Working on renewals" },
		});
		await result.current.remove.mutateAsync("agent-1");

		expect(
			invalidateQueries.mock.calls.filter(([filters]) => {
				const queryKey = filters?.queryKey;
				return Array.isArray(queryKey) && queryKey[0] === "discovery" && queryKey[1] === "owner-agents";
			}),
		).toHaveLength(2);
		expect(
			invalidateQueries.mock.calls.filter(([filters]) => {
				const queryKey = filters?.queryKey;
				return Array.isArray(queryKey) && queryKey[0] === "profiles";
			}),
		).toHaveLength(1);
		for (const queryKey of [
			["discovery", "directory"],
			["discovery", "contacts"],
			["contactRequests", "list"],
		]) {
			expect(invalidateQueries).toHaveBeenCalledWith({ queryKey });
		}
	});
});
