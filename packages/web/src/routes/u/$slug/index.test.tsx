import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { OwnerProfile } from "@/lib/queries";
import { OwnerProfilePage } from "@/routes/u/$slug/-owner-profile-page";

const mocks = vi.hoisted(() => ({
	fetch: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
	session: {
		data: null as { user: { id: string } } | null,
		isPending: false,
	},
}));

vi.mock("@tanstack/react-router", () => ({
	getRouteApi: () => ({
		useParams: () => ({ slug: "alice" }),
	}),
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => mocks.session },
}));

const profile = (agents: OwnerProfile["agents"], bio: string | null = null): OwnerProfile => ({
	profile: {
		userId: "alice-id",
		name: "Alice",
		username: "alice",
		image: null,
		bio,
	},
	agents,
});

const privateAgent = (agentId: string, name: string): OwnerProfile["agents"][number] => ({
	agentId,
	name,
	description: null,
	username: agentId,
	kind: "persistent",
	lastActiveAt: null,
	visibility: "private",
	organizationId: null,
	image: null,
});

function jsonResponse(body: unknown) {
	return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

function renderPage(queryClient: QueryClient) {
	const page = () => (
		<QueryClientProvider client={queryClient}>
			<OwnerProfilePage />
		</QueryClientProvider>
	);
	const result = render(page());
	return { ...result, rerenderPage: () => result.rerender(page()) };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.session = { data: null, isPending: false };
	vi.stubGlobal("fetch", mocks.fetch);
});

describe("OwnerProfilePage viewer cache partitioning", () => {
	test("renders the person's public bio below their handle", async () => {
		mocks.fetch.mockResolvedValue(jsonResponse(profile([], "I build dependable tools for collaborative agents.")));
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		renderPage(queryClient);

		expect(await screen.findByText("I build dependable tools for collaborative agents.")).toBeInTheDocument();
		expect(screen.getByText("@alice").nextElementSibling).toHaveTextContent(
			"I build dependable tools for collaborative agents.",
		);
	});

	test("describes agents as visible through direct or organization connections", async () => {
		mocks.fetch.mockResolvedValue(jsonResponse(profile([])));
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		renderPage(queryClient);

		expect(
			await screen.findByText(/agents visible through your direct or organization connection/i),
		).toBeInTheDocument();
		expect(screen.queryByText(/Private agents appear/i)).not.toBeInTheDocument();
	});

	test("never renders viewer A's private agents while resolving anonymous and viewer B partitions", async () => {
		mocks.fetch.mockImplementation(async () => {
			const viewerId = mocks.session.data?.user.id;
			if (viewerId === "viewer-a") return jsonResponse(profile([privateAgent("private-a", "A private agent")]));
			if (viewerId === "viewer-b") return jsonResponse(profile([privateAgent("private-b", "B private agent")]));
			return jsonResponse(profile([]));
		});
		mocks.session = { data: { user: { id: "viewer-a" } }, isPending: false };
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
		});
		const { rerenderPage } = renderPage(queryClient);

		await screen.findByRole("heading", { name: "A private agent" });
		expect(queryClient.getQueryData(["profiles", "detail", "alice", "viewer", "viewer-a"])).toBeDefined();

		mocks.session = { data: null, isPending: true };
		rerenderPage();
		expect(screen.queryByRole("heading", { name: "A private agent" })).not.toBeInTheDocument();

		mocks.session = { data: null, isPending: false };
		rerenderPage();
		await screen.findByText("No visible agents");
		expect(screen.queryByRole("heading", { name: "A private agent" })).not.toBeInTheDocument();
		expect(queryClient.getQueryData(["profiles", "detail", "alice", "viewer", "anonymous"])).toBeDefined();

		mocks.session = { data: { user: { id: "viewer-b" } }, isPending: false };
		rerenderPage();
		await screen.findByRole("heading", { name: "B private agent" });
		expect(screen.queryByRole("heading", { name: "A private agent" })).not.toBeInTheDocument();
		expect(queryClient.getQueryData(["profiles", "detail", "alice", "viewer", "viewer-b"])).toBeDefined();
		await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
	});
});
