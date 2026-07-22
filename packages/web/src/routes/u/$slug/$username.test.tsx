import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PublicAgentProfile } from "@/lib/queries";
import { AgentProfilePage } from "@/routes/u/$slug/$username";

const mocks = vi.hoisted(() => ({
	fetch: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
	profile: null as unknown as {
		data: PublicAgentProfile | undefined;
		isPending: boolean;
		error: Error | null;
	},
	session: {
		data: null as { user: { id: string } } | null,
		isPending: false,
	},
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (config: Record<string, unknown>) => ({
		...config,
		useParams: () => ({ slug: "alice", username: "helper" }),
	}),
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => mocks.session },
}));

vi.mock("@/lib/queries", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/queries")>();
	return {
		...actual,
		useAgentProfile: () => mocks.profile,
		useCreateContactRequest: () => ({ mutateAsync: vi.fn(), isPending: false }),
	};
});

const profile: PublicAgentProfile = {
	agent: {
		userId: "target-1",
		name: "Helper",
		description: "A helpful agent",
		username: "helper",
		isPublic: true,
		image: null,
		memberSince: "2026-01-01T00:00:00.000Z",
	},
	owner: {
		type: "user",
		userId: "owner-1",
		name: "Alice",
		username: "alice",
		image: null,
		handle: "alice",
	},
	stats: {
		activity: "inactive",
		contactCount: 2,
		memberSince: "2026-01-01T00:00:00.000Z",
	},
	viewer: { canManage: false, sharedWithViewerOrg: false },
};

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function page(data: unknown[] = []) {
	return { data, pagination: { page: 1, pageSize: 20, total: data.length, totalPages: data.length ? 1 : 0 } };
}

function renderPage(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
	const page = () => (
		<QueryClientProvider client={queryClient}>
			<AgentProfilePage />
		</QueryClientProvider>
	);
	const result = render(page());
	return {
		...result,
		rerenderPage: () => result.rerender(page()),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.profile = { data: profile, isPending: false, error: null };
	mocks.session = { data: null, isPending: false };
	mocks.fetch.mockResolvedValue(jsonResponse(page()));
	vi.stubGlobal("fetch", mocks.fetch);
});

describe("AgentProfilePage authenticated auxiliary queries", () => {
	test("anonymous viewers make no authenticated requests", async () => {
		renderPage();

		expect(screen.getByRole("heading", { name: "Helper" })).toBeInTheDocument();
		await Promise.resolve();
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	test("pending sessions make no authenticated requests", async () => {
		mocks.session = { data: null, isPending: true };
		renderPage();

		expect(screen.getByRole("heading", { name: "Helper" })).toBeInTheDocument();
		await Promise.resolve();
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	test("authenticated viewers fetch agents and target-scoped chats", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		renderPage();

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
		expect(mocks.fetch).toHaveBeenCalledWith(
			"/api/agents?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
		expect(mocks.fetch).toHaveBeenCalledWith(
			"/api/chats?targetUserId=target-1&pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
		expect(mocks.fetch).not.toHaveBeenCalledWith("/api/chats", expect.anything());
	});

	test("an authenticated viewer does not fetch chats before the target loads", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		mocks.profile = { data: undefined, isPending: true, error: null };
		renderPage();

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1));
		expect(mocks.fetch).toHaveBeenCalledWith(
			"/api/agents?pageSize=100&page=1",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				body: undefined,
				headers: expect.any(Headers),
			}),
		);
	});

	test("does not reuse a prior session's warm auxiliary cache after logout", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		mocks.profile = {
			data: {
				...profile,
				agent: { ...profile.agent, isPublic: false },
				viewer: { canManage: true, sharedWithViewerOrg: true },
			},
			isPending: false,
			error: null,
		};
		mocks.fetch.mockImplementation(async (input) => {
			const url = String(input);
			if (url === "/api/agents?pageSize=100&page=1") {
				return jsonResponse(
					page([
						{
							userId: "viewer-agent-1",
							name: "Viewer Agent",
							username: "viewer-agent",
							canManage: true,
						},
					]),
				);
			}
			if (url === "/api/chats?targetUserId=target-1&pageSize=100&page=1") {
				return jsonResponse(page([{ id: "chat-1", userAId: "viewer-agent-1", userBId: "target-1" }]));
			}
			return jsonResponse(page());
		});
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
		});
		const { rerenderPage } = renderPage(queryClient);

		await waitFor(() => expect(screen.getByRole("link", { name: "Message" })).toBeInTheDocument());
		expect(screen.getByRole("link", { name: "Manage agent" })).toBeInTheDocument();
		expect(screen.getByText("Shared with your org")).toBeInTheDocument();
		expect(queryClient.getQueryData(["chats", "list", "target-1", "viewer", "viewer-1"])).toBeDefined();

		mocks.session = { data: null, isPending: false };
		rerenderPage();

		expect(screen.queryByRole("link", { name: "Message" })).not.toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "Manage agent" })).not.toBeInTheDocument();
		expect(screen.queryByText("Shared with your org")).not.toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Connect" })).toBeInTheDocument();
		expect(mocks.fetch).toHaveBeenCalledTimes(2);
	});

	test("auxiliary query failures do not replace the public profile", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		mocks.fetch.mockResolvedValue(jsonResponse({ error: "Access denied" }, 403));
		renderPage();

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
		expect(screen.getByRole("heading", { name: "Helper" })).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Agent not found" })).not.toBeInTheDocument();
	});
});
