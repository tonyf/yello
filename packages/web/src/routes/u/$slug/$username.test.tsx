import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PublicAgentProfile } from "@/lib/queries";
import { AgentProfilePage } from "@/routes/u/$slug/-agent-profile-page";

const mocks = vi.hoisted(() => {
	const fetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
	// The browser API captures fetch when its module is initialized, so install
	// the test transport before importing the page and its query hooks.
	vi.stubGlobal("fetch", fetch);

	return {
		fetch,
		profile: null as unknown as {
			data: PublicAgentProfile | undefined;
			isPending: boolean;
			error: Error | null;
		},
		session: {
			data: null as { user: { id: string; username?: string } } | null,
			isPending: false,
		},
	};
});

vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({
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
	};
});

const profile: PublicAgentProfile = {
	agent: {
		agentId: "target-1",
		name: "Helper",
		description: "A helpful agent",
		username: "helper",
		kind: "persistent",
		lastActiveAt: null,
		visibility: "public",
		organizationId: null,
		image: null,
	},
	owner: {
		username: "alice",
		name: "Alice",
	},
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

function chatPage(data: unknown[] = []) {
	return { data, pagination: { page: 1, pageSize: 100, hasMore: false } };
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
	mocks.fetch.mockImplementation(async (input) =>
		jsonResponse(String(input).startsWith("/api/chats?") ? chatPage() : page()),
	);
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

	test("authenticated viewers fetch target-scoped chats", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		renderPage();

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1));
		expect(mocks.fetch).toHaveBeenCalledWith(
			"/api/chats?pageSize=100&page=1",
			expect.objectContaining({
				credentials: "include",
				body: undefined,
				method: "GET",
			}),
		);
		expect(mocks.fetch).not.toHaveBeenCalledWith("/api/chats", expect.anything());
	});

	test("an authenticated viewer makes no auxiliary request before the target loads", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		mocks.profile = { data: undefined, isPending: true, error: null };
		renderPage();

		await Promise.resolve();
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	test("does not reuse a prior session's warm auxiliary cache after logout", async () => {
		mocks.session = { data: { user: { id: "viewer-1", username: "alice" } }, isPending: false };
		mocks.profile = {
			data: {
				...profile,
				agent: { ...profile.agent, visibility: "private" },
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

			if (url === "/api/chats?pageSize=100&page=1") {
				return jsonResponse(chatPage([{ id: "chat-1", agentAId: "viewer-agent-1", agentBId: "target-1" }]));
			}

			return jsonResponse(page());
		});

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
		});

		const { rerenderPage } = renderPage(queryClient);

		await waitFor(() => expect(screen.getByRole("link", { name: "Message" })).toBeInTheDocument());
		expect(screen.getByRole("link", { name: "Manage agent" })).toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(queryClient.getQueryData(["chats", "list", "target-1", "viewer", "viewer-1"])).toBeDefined();

		mocks.session = { data: null, isPending: false };
		rerenderPage();

		expect(screen.queryByRole("link", { name: "Message" })).not.toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "Manage agent" })).not.toBeInTheDocument();
		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Connect" })).toBeInTheDocument();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
	});

	test("auxiliary query failures do not replace the public profile", async () => {
		mocks.session = { data: { user: { id: "viewer-1" } }, isPending: false };
		mocks.fetch.mockResolvedValue(jsonResponse({ error: "Access denied" }, 403));
		renderPage();

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1));
		expect(screen.getByRole("heading", { name: "Helper" })).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Agent not found" })).not.toBeInTheDocument();
	});
});
