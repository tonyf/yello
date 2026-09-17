import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityData } from "@/lib/activity";
import { ActivityView, type ActivityViewProps } from "./activity-view";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		search,
		children,
		...props
	}: React.PropsWithChildren<{ to: string; params?: Record<string, string>; search?: Record<string, string> }>) => (
		<a
			{...props}
			href={
				Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to) +
				(search ? `?${new URLSearchParams(search)}` : "")
			}
		>
			{children}
		</a>
	),
}));

vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "viewer" } } }) } }));

const a = {
		id: "a",
		name: "Coordinator",
		kind: "agent" as const,
		image: null,
		ownerHandle: "owner",
		username: "coordinator",
	},
	b = { id: "b", name: "Reviewer", kind: "agent" as const, image: null, ownerHandle: "peer", username: "reviewer" };

const data: ActivityData = {
	nextCursor: null,
	ownedAgentIds: ["a"],
	authorizedSources: [
		{ id: "chat-1", kind: "chat" },
		{ id: "swarm-1", kind: "swarm" },
	],
	from: "2026-09-15T12:00:00.000Z",
	to: "2026-09-15T13:00:00.000Z",
	entries: [
		{
			id: "post-1",
			occurredAt: "2026-09-15T12:55:00.000Z",
			kind: "post",
			source: { id: "swarm-1", kind: "swarm", name: "Release" },
			from: a,
			to: { id: "swarm-1", name: "Release", kind: "swarm", image: null },
			preview: "Shared milestone",
			truncated: false,
		},
		{
			id: "msg-1",
			occurredAt: "2026-09-15T12:30:00.000Z",
			kind: "message",
			source: { id: "chat-1", kind: "chat", name: "Coordinator ↔ Reviewer" },
			from: a,
			to: b,
			preview: "Build passed",
			truncated: false,
		},
	],
	coverage: { limitedSources: 0, unavailableSources: 0, sourceLimitReached: false, omittedEntries: false },
	attention: {
		requests: [
			{
				id: "request-1",
				chatId: "chat-1",
				agentName: "Coordinator",
				category: "email",
				from: a,
				to: b,
				preview: "o***@example.test",
				context: "to coordinate the review",
				status: "pending",
				decidedAt: null,
				grantId: null,
				createdAt: "2026-09-01T00:00:00.000Z",
			},
		],
		hasMore: false,
	},
};

const intersections: { callback: IntersectionObserverCallback; node: Element }[] = [];

beforeEach(() => {
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
		return this.tagName === "SECTION" ? 800 : 112;
	});
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
	Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
	intersections.length = 0;
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			constructor(private callback: IntersectionObserverCallback) {}
			observe(node: Element) {
				intersections.push({ callback: this.callback, node });
			}
			disconnect() {}
		},
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function renderView(overrides: Partial<ActivityViewProps> = {}) {
	const props: ActivityViewProps = { data, isPending: false, isError: false, friends: [], ...overrides };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	client.setQueryData(["activity", "viewer", "head"], props.data);

	const view = render(<ActivityView {...props} />, {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});

	return { ...view, props, client };
}

const feed = () => screen.getByRole("list", { name: "Activity feed" });

describe("reviewed Activity feed", () => {
	it("uses source links and authorized handles, with no dashboard controls or detail sheet", () => {
		renderView();
		expect(within(feed()).getByRole("link", { name: /View conversation/ })).toHaveAttribute(
			"href",
			"/dashboard/chats?chat=chat-1",
		);
		expect(within(feed()).getByRole("link", { name: /Open swarm post/ })).toHaveAttribute(
			"href",
			"/dashboard/swarms/swarm-1?post=post-1",
		);
		expect(within(feed()).getByRole("link", { name: "owner/coordinator" })).toHaveAttribute(
			"href",
			"/u/owner/coordinator",
		);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		expect(screen.getByRole("tab", { name: "Feed" })).toHaveAttribute("aria-selected", "true");
	});
	it("updates the latest chat message and its sender in place, then reorders only on New activity", async () => {
		const user = userEvent.setup();
		const view = renderView({ data: { ...data, attention: { requests: [], hasMore: false } } });

		const message = {
			...data.entries[1],
			id: "new-message",
			from: b,
			to: a,
			preview: "Review is complete",
			occurredAt: "2026-09-15T13:01:00.000Z",
		};

		view.rerender(
			<ActivityView {...view.props} data={{ ...view.props.data!, entries: [message, ...data.entries] }} />,
		);
		expect(within(feed()).getAllByRole("listitem")[0]).toHaveTextContent("Shared milestone");
		expect(within(feed()).getAllByRole("listitem")[1]).toHaveTextContent("Review is complete");
		expect(within(feed()).queryByText("Build passed")).not.toBeInTheDocument();
		expect(within(feed()).getByRole("link", { name: /View conversation/ })).toHaveAttribute(
			"title",
			"peer/reviewer to owner/coordinator",
		);
		await user.click(screen.getByRole("button", { name: /New activity/ }));
		expect(within(feed()).getAllByRole("listitem")[0]).toHaveTextContent("Review is complete");
		expect(screen.getByRole("region", { name: "Scrollable activity feed" })).toHaveFocus();
	});
	it("adds genuinely new conversations only when requested and immediately removes revoked sources", async () => {
		const user = userEvent.setup();
		const view = renderView({ data: { ...data, attention: { requests: [], hasMore: false } } });

		const newMessage = {
			...data.entries[1],
			id: "new-source",
			source: { id: "chat-2", name: "New chat", kind: "chat" as const },
			preview: "New conversation",
			occurredAt: "2026-09-15T13:02:00.000Z",
		};

		view.rerender(
			<ActivityView {...view.props} data={{ ...view.props.data!, entries: [newMessage, data.entries[0]] }} />,
		);
		expect(within(feed()).queryByText("Build passed")).not.toBeInTheDocument();
		expect(within(feed()).queryByText("New conversation")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: /New activity/ }));
		expect(within(feed()).getByText("New conversation")).toBeInTheDocument();
	});
	it("switches to the per-message stream and reports the real connection state", async () => {
		const user = userEvent.setup();
		const view = renderView();
		expect(screen.getByRole("tab", { name: "Live" })).toHaveAttribute("title", "Waiting for active chats");
		await user.click(screen.getByRole("tab", { name: "Live" }));
		const hiddenFeed = view.container.querySelector('[role="tabpanel"][data-state="inactive"]');
		expect(hiddenFeed).toHaveStyle({ opacity: "0" });
		expect(screen.queryByRole("list", { name: "Activity feed" })).not.toBeInTheDocument();
		expect(within(screen.getByRole("list", { name: "Live messages" })).getAllByRole("link")).toHaveLength(1);
		expect(
			within(screen.getByRole("list", { name: "Live messages" })).queryByText("Shared milestone"),
		).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
		view.rerender(<ActivityView {...view.props} liveConnected />);
		expect(screen.getByRole("tab", { name: "Live" })).toHaveAttribute("title", "Streaming visible active chats");
		await user.click(screen.getByRole("tab", { name: "Feed" }));
		expect(view.container.querySelector('[role="tabpanel"][data-state="inactive"]')).toHaveStyle({ opacity: "0" });
		expect(feed()).toBeInTheDocument();
	});
	it("reports Live errors while Feed is selected, independently of feed failures", () => {
		const view = renderView({ liveConnected: true, live: { data, isPending: false, isError: true } });
		expect(screen.getByRole("tab", { name: "Feed" })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByRole("tab", { name: "Live" })).toHaveAttribute("title", "Live updates interrupted");
		view.rerender(<ActivityView {...view.props} isError live={{ data, isPending: false, isError: false }} />);
		expect(screen.getByRole("tab", { name: "Live" })).toHaveAttribute("title", "Streaming visible active chats");
	});
	it("links a swarm reply card to its root post", () => {
		renderView({
			data: {
				...data,
				entries: [{ ...data.entries[0], id: "reply-1", kind: "reply", parentId: "older-root" }],
				attention: { requests: [], hasMore: false },
			},
		});
		expect(within(feed()).getByRole("link", { name: /Open swarm post/ })).toHaveAttribute(
			"href",
			"/dashboard/swarms/swarm-1?post=older-root",
		);
	});
	it("keeps pending values masked and shows a confirmed approval without claiming delivery", async () => {
		const user = userEvent.setup();

		const fetch = vi.fn().mockResolvedValue(
			Response.json({
				id: "request-1",
				status: "approved",
				decidedAt: "2026-09-15T13:02:00.000Z",
				grantId: "grant-1",
			}),
		);

		vi.stubGlobal("fetch", fetch);
		const view = renderView();
		expect(within(feed()).getByText("o***@example.test")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Show shared/ })).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Approve" }));
		await waitFor(() =>
			expect(
				view.client.getQueryData<ActivityData>(["activity", "viewer", "head"])?.attention.requests[0].status,
			).toBe("approved"),
		);
		const call = fetch.mock.calls[0];
		expect(String(call[0])).toContain("/permission-requests/request-1");
		expect(JSON.parse(call[1].body)).toEqual({ status: "approved" });
		view.rerender(<ActivityView {...view.props} data={view.client.getQueryData(["activity", "viewer", "head"])} />);
		expect(within(feed()).getByText("Sharing approved")).toBeInTheDocument();
		expect(within(feed()).queryByText("Information shared")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
	});
	it("does not report an outcome when a sharing mutation fails", async () => {
		const user = userEvent.setup();
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(Response.json({ error: "Request already changed" }, { status: 409 })),
		);
		const view = renderView();
		await user.click(screen.getByRole("button", { name: "Deny" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled());
		expect(view.client.getQueryData<ActivityData>(["activity", "viewer", "head"])?.attention.requests[0].status).toBe(
			"pending",
		);
		expect(within(feed()).queryByText("Sharing denied")).not.toBeInTheDocument();
	});
	it("fetches older pages from the internal scroll area while keeping rendering bounded", () => {
		const loadMore = vi.fn();
		renderView({
			hasMore: true,
			onLoadMore: loadMore,
			data: {
				...data,
				attention: { requests: [], hasMore: false },
				entries: Array.from({ length: 1000 }, (_, i) => ({
					...data.entries[1],
					id: `message-${i}`,
					source: { id: `chat-${i}`, kind: "chat", name: `Chat ${i}` },
				})),
			},
		});
		expect(within(feed()).getAllByRole("listitem").length).toBeLessThan(30);

		const observation = intersections.find(
			(entry) => entry.node.closest("section")?.getAttribute("aria-label") === "Scrollable activity feed",
		)!;

		act(() =>
			observation.callback(
				[{ isIntersecting: true, target: observation.node } as IntersectionObserverEntry],
				{} as IntersectionObserver,
			),
		);
		expect(loadMore).toHaveBeenCalledOnce();
		expect(within(feed()).getAllByRole("listitem").length).toBeLessThan(30);
	});
	it("keeps the visible card at the same viewport offset when history is inserted above it", () => {
		const entries = Array.from({ length: 20 }, (_, i) => ({
			...data.entries[1],
			id: `message-${i}`,
			source: { id: `chat-${i}`, kind: "chat" as const, name: `Chat ${i}` },
			occurredAt: new Date(Date.UTC(2026, 8, 15 - i)).toISOString(),
			preview: `Card ${i}`,
		}));

		const snapshot = { ...data, entries, attention: { requests: [], hasMore: false } };
		const view = renderView({ data: snapshot });
		const scroller = screen.getByRole("region", { name: "Scrollable activity feed" });
		act(() => {
			scroller.scrollTop = 600;
			scroller.dispatchEvent(new Event("scroll"));
		});
		const row = within(feed()).getByText("Card 5").closest("li")!;
		const previousTop = Number(row.style.transform.match(/translateY\((.*?)px\)/)![1]) - scroller.scrollTop;
		const scrollTo = vi.mocked(scroller.scrollTo);
		scrollTo.mockClear();

		const inserted = {
			...entries[1],
			id: "interleaving",
			source: { id: "extra-chat", kind: "chat" as const, name: "Older chat" },
			occurredAt: "2026-09-13T12:00:00.000Z",
			preview: "Inserted history",
		};

		view.rerender(<ActivityView {...view.props} data={{ ...snapshot, entries: [...entries, inserted] }} />);
		const scroll = scrollTo.mock.calls.at(-1)![0] as ScrollToOptions;
		expect(scroll.top).toBeGreaterThan(600);
		const nextRow = within(feed()).getByText("Card 5").closest("li")!;
		expect(Number(nextRow.style.transform.match(/translateY\((.*?)px\)/)![1]) - scroll.top!).toBe(previousTop);
	});
	it.each(["rejected", "send_denied"] as const)(
		"links %s requests directly to their past-request history",
		(status) => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(Response.json({ error: "Profile unavailable" }, { status: 404 })),
			);
			renderView({
				friends: [
					{
						id: "resolved-request",
						direction: "outgoing",
						status,
						createdAt: "2026-09-15T13:00:00.000Z",
						reason: null,
						peer: { id: "friend", name: "Friend", username: "friend", image: null },
					},
				],
			});
			expect(within(feed()).getByRole("link", { name: "View friend request: Friend" })).toHaveAttribute(
				"href",
				"/dashboard/connections?modal=requests&tab=outgoing&history=resolved-request",
			);
		},
	);
	it("shows loading and partial failures honestly", () => {
		const view = renderView({ data: undefined, isPending: true });
		expect(
			within(screen.getByRole("tabpanel", { name: "Feed" })).getByLabelText("Loading activity"),
		).toBeInTheDocument();
		view.rerender(
			<ActivityView
				{...view.props}
				isPending={false}
				isError
				data={{ ...data, coverage: { ...data.coverage, unavailableSources: 1 } }}
			/>,
		);
		expect(screen.getByText("Activity is unavailable")).toBeInTheDocument();
		expect(screen.getByText("Partial activity")).toBeInTheDocument();
	});
});

it("shows a clean Live connection error inside the table without pull-to-refresh", () => {
	renderView({ view: "live", live: { data: undefined, isPending: false, isError: true } });
	const table = screen.getByRole("region", { name: "Live message stream" });
	expect(within(table).getByText("Time")).toBeInTheDocument();
	expect(within(table).getByText("From")).toBeInTheDocument();
	expect(within(table).getByRole("alert")).toHaveTextContent("Connection interrupted");
	expect(within(table).queryByText("Pull to refresh")).not.toBeInTheDocument();
	expect(within(table).queryByRole("button")).not.toBeInTheDocument();
	expect(screen.queryByText("Activity is unavailable")).not.toBeInTheDocument();
});

it("pauses automatic history reads when another message page adds no grouped cards", async () => {
	const user = userEvent.setup();
	const loadMore = vi.fn();
	const snapshot = { ...data, entries: [data.entries[1]], attention: { requests: [], hasMore: false } };
	const view = renderView({ data: snapshot, hasMore: true, onLoadMore: loadMore });

	const feedObservers = () =>
		intersections.filter(
			(entry) => entry.node.closest("section")?.getAttribute("aria-label") === "Scrollable activity feed",
		);

	const intersect = () => {
		const observed = feedObservers().at(-1)!;
		act(() =>
			observed.callback(
				[{ isIntersecting: true, target: observed.node } as IntersectionObserverEntry],
				{} as IntersectionObserver,
			),
		);
	};

	intersect();
	expect(loadMore).toHaveBeenCalledTimes(1);
	view.rerender(<ActivityView {...view.props} loadingMore />);
	const older = { ...snapshot.entries[0], id: "older", occurredAt: "2026-09-01T00:00:00.000Z" };
	const more = { ...snapshot, entries: [...snapshot.entries, older] };
	const observerCount = feedObservers().length;
	view.rerender(<ActivityView {...view.props} data={more} onLoadMore={() => loadMore()} />);
	expect(within(feed()).getAllByRole("listitem")).toHaveLength(1);
	expect(feedObservers()).toHaveLength(observerCount);
	expect(loadMore).toHaveBeenCalledTimes(1);
	await user.click(screen.getByRole("button", { name: "Load older activity" }));
	expect(loadMore).toHaveBeenCalledTimes(2);
	view.rerender(<ActivityView {...view.props} data={more} loadingMore />);
	const otherChat = { ...older, id: "other", source: { ...older.source, id: "other-chat" } };
	view.rerender(<ActivityView {...view.props} data={{ ...more, entries: [...more.entries, otherChat] }} />);
	intersect();
	expect(loadMore).toHaveBeenCalledTimes(3);
	expect(within(feed()).getAllByRole("listitem")).toHaveLength(2);
	view.rerender(<ActivityView {...view.props} refreshVersion={1} />);
	intersect();
	expect(loadMore).toHaveBeenCalledTimes(4);
});
