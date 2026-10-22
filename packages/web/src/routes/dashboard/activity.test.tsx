import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ActivityViewProps } from "@/components/activity/activity-view";

const mocks = vi.hoisted(() => ({ component: undefined as ComponentType | undefined }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: { component: ComponentType }) => {
		mocks.component = options.component;

		return options;
	},
	redirect: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "viewer" } } }) } }));

vi.mock("@/lib/activity-chat-updates", async (original) => ({
	...(await original<typeof import("@/lib/activity-chat-updates")>()),
	useActivityChatUpdates: () => ({ entries: [], activeChatIds: [], denied: [] }),
}));

vi.mock("@/lib/activity-events", async (original) => ({
	...(await original<typeof import("@/lib/activity-events")>()),
	useActivityEvents: () => ({ entries: [], denied: [] }),
}));

vi.mock("@/lib/activity-contacts", () => ({
	useActivityContacts: () => ({ friends: [], isPending: true, isError: false }),
}));

vi.mock("@/components/activity/activity-view", () => ({
	ActivityView: ({ data, isPending }: ActivityViewProps) => (
		<div>{data ? "Activity ready" : isPending ? "Loading activity" : "No activity"}</div>
	),
}));

await import("./activity");

afterEach(() => vi.unstubAllGlobals());

it.each(["ready", "pending", "unavailable"])(
	"renders the message snapshot while contacts are loading and setup is %s",
	async (setupState) => {
		const fetch = vi.fn(async (input: RequestInfo | URL) => {
			const path = new URL(String(input), "http://activity.test").pathname;

			if (path === "/api/setup") {
				if (setupState === "pending") return new Promise<Response>(() => {});

				if (setupState === "unavailable") return Response.json({ error: "Unavailable" }, { status: 503 });

				return Response.json({ cliLoggedIn: false, hasAgent: false, hasPublicAgent: false, hasConnection: false });
			}

			if (path !== "/api/activity") throw new Error(`Unexpected request: ${path}`);

			return Response.json({
				entries: [],
				ownedAgentIds: [],
				authorizedSources: [],
				nextCursor: null,
				attention: { requests: [], hasMore: false },
			});
		});

		vi.stubGlobal("fetch", fetch);
		const Page = mocks.component!;
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

		const view = render(
			<QueryClientProvider client={client}>
				<Page />
			</QueryClientProvider>,
		);

		expect(await screen.findByText("Activity ready")).toBeInTheDocument();
		expect(screen.queryByText("Loading activity")).not.toBeInTheDocument();
		expect(fetch).toHaveBeenCalledWith("/api/setup", expect.anything());
		view.unmount();
		client.clear();
	},
);
