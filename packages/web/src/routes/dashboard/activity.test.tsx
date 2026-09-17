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

it("renders the message snapshot while contact activity is still loading", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue(
			Response.json({
				entries: [],
				ownedAgentIds: [],
				authorizedSources: [],
				nextCursor: null,
				attention: { requests: [], hasMore: false },
			}),
		),
	);
	const Page = mocks.component!;
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<Page />
		</QueryClientProvider>,
	);
	expect(await screen.findByText("Activity ready")).toBeInTheDocument();
	expect(screen.queryByText("Loading activity")).not.toBeInTheDocument();
	client.clear();
});
