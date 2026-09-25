import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityData } from "@/lib/activity";
import { queryKeys } from "@/lib/queries";
import {
	AGENT_ONBOARDING_PROMPT,
	CLAUDE_PLUGIN_COMMAND,
	CODEX_PLUGIN_COMMAND,
	PI_INSTALL_COMMAND,
	CLI_INSTALL_COMMAND,
	CLI_LOGIN_COMMAND,
	CLI_WINDOWS_INSTALL_COMMAND,
} from "@/lib/setup-commands";
import { ActivityView, type ActivityViewProps } from "./activity-view";
import type { SetupChecklistProps } from "./setup-cards";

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

vi.mock("@/lib/auth-client", () => ({
	authClient: { useSession: () => ({ data: { user: { id: "viewer", username: "tony" } } }) },
}));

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
	client.setQueryDefaults(queryKeys.agents.list(), { staleTime: Infinity });
	client.setQueryData([...queryKeys.agents.list(), "viewer", "viewer", { search: "", kind: undefined }], {
		pages: [{ agents: [], pagination: { page: 1, pageSize: 50, hasMore: false } }],
		pageParams: [1],
	});

	const view = render(<ActivityView {...props} />, {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});

	return { ...view, props, client };
}

const feed = () => screen.getByRole("list", { name: "Activity feed" });

const emptyData: ActivityData = {
	...data,
	entries: [],
	ownedAgentIds: [],
	attention: { requests: [], hasMore: false },
};

const checklist: SetupChecklistProps = {
	status: { cliLoggedIn: false, hasAgent: false, hasPublicAgent: false, hasConnection: false },
	isPending: false,
	isError: false,
	isFetching: false,
	onRefresh: vi.fn(),
	viewerId: "viewer",
};

function renderSetup(setup: Partial<SetupChecklistProps> = {}, props: Partial<ActivityViewProps> = {}) {
	return renderView({ data: emptyData, setup: { ...checklist, ...setup }, ...props });
}

describe("Activity setup checklist", () => {
	it("opens a tall setup checklist at its first step", () => {
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
			return this.tagName === "SECTION" ? 800 : this.tagName === "LI" ? 1_200 : 112;
		});
		renderSetup({}, { onRefresh: vi.fn().mockResolvedValue(undefined) });
		const scroller = screen.getByRole("region", { name: "Scrollable activity feed" });

		const movements = vi
			.mocked(scroller.scrollTo)
			.mock.calls.map(([options]) => (options as ScrollToOptions)?.top ?? 0);

		expect(movements.some((top) => top > 0)).toBe(false);
	});

	it.each([200, 403])("publishes the selected agent and waits for verified progress (%s)", async (status) => {
		const user = userEvent.setup();
		const onRefresh = vi.fn();

		const agents = ["First agent", "Second agent"].map((name, index) => ({
			agentId: `agent-${index}`,
			name,
			username: `agent-${index}`,
			visibility: "private",
			kind: "persistent",
			organizationId: null,
			description: null,
			image: null,
		}));

		const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
			if (init?.method === "PATCH")
				return Response.json(
					status === 200
						? { ...agents[1], id: "agent-1", userId: "viewer", visibility: "public" }
						: { message: "Visibility update rejected" },
					{ status },
				);

			return Response.json({ agents, pagination: { page: 1, pageSize: 50, hasMore: false } });
		});

		const { client } = renderSetup({
			status: { cliLoggedIn: true, hasAgent: true, hasPublicAgent: false, hasConnection: false },
			onRefresh,
		});

		act(() =>
			client.setQueryData([...queryKeys.agents.list(), "viewer", "viewer", { search: "", kind: undefined }], {
				pages: [{ agents, pagination: { page: 1, pageSize: 50, hasMore: false } }],
				pageParams: [1],
			}),
		);
		await user.click(await screen.findByRole("combobox", { name: "Agent" }));
		await user.click(screen.getByRole("option", { name: "Second agent" }));
		await user.click(screen.getByRole("button", { name: "Go public" }));
		await waitFor(() =>
			expect(fetch).toHaveBeenCalledWith(
				"/api/agents/agent-1",
				expect.objectContaining({
					method: "PATCH",
					body: JSON.stringify({ visibility: "public" }),
				}),
			),
		);

		if (status === 200) await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce());
		else {
			expect(await screen.findByRole("alert")).toHaveTextContent("Visibility update rejected");
			expect(onRefresh).not.toHaveBeenCalled();
		}

		expect(screen.getByRole("checkbox", { name: "Go public" })).not.toBeChecked();
		client.clear();
	});

	it("shows copyable installation, login, and agent instructions directly on the cards", async () => {
		const user = userEvent.setup();
		const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
		renderSetup({}, { onRefresh: vi.fn().mockResolvedValue(undefined) });
		expect(screen.getAllByRole("checkbox")).toHaveLength(4);
		expect(screen.getByText("0 of 4 complete")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Copy install the cli" }));
		expect(copy).toHaveBeenLastCalledWith(CLI_INSTALL_COMMAND);
		await user.click(screen.getByRole("button", { name: "Copy sign in" }));
		expect(copy).toHaveBeenLastCalledWith(CLI_LOGIN_COMMAND);
		await user.click(screen.getByRole("tab", { name: "Windows" }));
		await user.click(screen.getByRole("button", { name: "Copy install with powershell" }));
		expect(copy).toHaveBeenLastCalledWith(CLI_WINDOWS_INSTALL_COMMAND);
		const codexCommand = screen.getByRole("button", { name: "Copy install the codex plugin" });
		await user.click(codexCommand);
		expect(copy).toHaveBeenLastCalledWith(CODEX_PLUGIN_COMMAND);
		await waitFor(() => expect(codexCommand.querySelector('span[style*="--shiki-dark"]')).not.toBeNull());
		expect(codexCommand.textContent).toBe(CODEX_PLUGIN_COMMAND);
		expect(screen.getByText(/trust the Yello hooks, then start a new task/)).toBeInTheDocument();
		await user.click(screen.getByRole("tab", { name: "Claude Code" }));
		await user.click(screen.getByRole("button", { name: "Copy install the claude code plugin" }));
		expect(copy).toHaveBeenLastCalledWith(CLAUDE_PLUGIN_COMMAND);
		expect(screen.getByText(/Restart Claude Code/)).toBeInTheDocument();
		await user.click(screen.getByRole("tab", { name: "pi" }));
		await user.click(screen.getByRole("button", { name: "Copy install the pi package" }));
		expect(copy).toHaveBeenLastCalledWith(PI_INSTALL_COMMAND);
		expect(screen.getByText("/reload")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Let your agent finish setup" }));
		expect(copy).toHaveBeenLastCalledWith(AGENT_ONBOARDING_PROMPT);
		expect(screen.queryByText(/yello agent create/)).not.toBeInTheDocument();
		expect(screen.getByLabelText("Your friend’s handle")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Find friend" })).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Copy invite link" })).not.toBeInTheDocument();

		for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).not.toBeChecked();
	});

	it("checks verified steps and keeps the remaining todos alongside arriving activity", () => {
		const status = { cliLoggedIn: true, hasAgent: true, hasPublicAgent: true, hasConnection: false };
		const view = renderSetup({ status });
		expect(screen.getByText("3 of 4 complete")).toBeInTheDocument();
		expect(screen.getByRole("checkbox", { name: "Install the CLI and sign in" })).toBeChecked();
		expect(screen.getByRole("checkbox", { name: "Connect your coding tool" })).toBeChecked();
		expect(screen.getByRole("checkbox", { name: "Go public" })).toBeChecked();
		expect(screen.getByRole("checkbox", { name: "Add a friend" })).not.toBeChecked();
		expect(screen.queryByRole("button", { name: "Copy install the cli" })).not.toBeInTheDocument();
		view.rerender(<ActivityView {...view.props} data={data} />);
		expect(screen.getByRole("list", { name: "Setup checklist" })).toBeInTheDocument();
		expect(within(feed()).getByText("Build passed")).toBeInTheDocument();
		view.rerender(
			<ActivityView
				{...view.props}
				data={data}
				setup={{ ...checklist, status: { ...status, hasConnection: true } }}
			/>,
		);
		expect(screen.queryByRole("list", { name: "Setup checklist" })).not.toBeInTheDocument();
	});

	it("hides the checklist once setup is complete, even before activity arrives", () => {
		renderSetup({ status: { cliLoggedIn: true, hasAgent: true, hasPublicAgent: true, hasConnection: true } });
		expect(screen.queryByRole("list", { name: "Setup checklist" })).not.toBeInTheDocument();
		expect(screen.getByText("No activity yet.")).toBeInTheDocument();
	});

	it.each([
		{ data: undefined, isPending: true },
		{ data: emptyData, isError: true },
		{ data: { ...emptyData, coverage: { ...data.coverage, unavailableSources: 1 } } },
	])("does not present failed or pending Activity as first-run setup: %j", (props) => {
		renderSetup({}, props);
		expect(screen.queryByRole("list", { name: "Setup checklist" })).not.toBeInTheDocument();
	});

	it("shows loading and errors as unknown progress rather than unchecked tasks", async () => {
		const user = userEvent.setup();
		const refresh = vi.fn();
		const view = renderSetup({ status: undefined, isPending: true });
		expect(screen.getByLabelText("Loading setup progress")).toBeInTheDocument();
		expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
		view.rerender(
			<ActivityView
				{...view.props}
				setup={{ ...checklist, status: undefined, isError: true, onRefresh: refresh }}
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t check setup progress");
		expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Check setup progress" }));
		expect(refresh).toHaveBeenCalledOnce();
	});
});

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
		expect(screen.queryByRole("tab")).not.toBeInTheDocument();
	});
	it("moves the latest streamed chat message to the top automatically", () => {
		const view = renderView({ data: { ...data, attention: { requests: [], hasMore: false } } });

		const message = {
			...data.entries[1],
			id: "new-message",
			from: b,
			to: a,
			preview: "Review is complete",
			occurredAt: "2026-09-15T13:01:00.000Z",
		};

		view.rerender(<ActivityView {...view.props} chatUpdates={[message]} />);
		expect(within(feed()).getAllByRole("listitem")[0]).toHaveTextContent("Review is complete");
		expect(within(feed()).getAllByRole("listitem")[1]).toHaveTextContent("Shared milestone");
		expect(within(feed()).queryByText("Build passed")).not.toBeInTheDocument();
		expect(within(feed()).getByRole("link", { name: /View conversation/ })).toHaveAttribute(
			"title",
			"peer/reviewer to owner/coordinator",
		);
		expect(screen.queryByRole("button", { name: /New activity/ })).not.toBeInTheDocument();
		expect(screen.getByRole("region", { name: "Scrollable activity feed" }).scrollTop).toBe(0);
	});
	it("inserts a new conversation absent from the snapshot and immediately removes revoked sources", () => {
		const view = renderView({ data: { ...data, attention: { requests: [], hasMore: false } } });

		const message = {
			...data.entries[1],
			id: "new-source",
			source: { id: "chat-2", name: "New chat", kind: "chat" as const },
			preview: "New conversation",
			occurredAt: "2026-09-15T13:02:00.000Z",
		};

		view.rerender(<ActivityView {...view.props} chatUpdates={[message]} deniedChatIds={["chat-1"]} />);
		expect(within(feed()).queryByText("Build passed")).not.toBeInTheDocument();
		expect(within(feed()).getAllByRole("listitem")[0]).toHaveTextContent("New conversation");
	});

	it("renders Markdown in chat and swarm previews while keeping card navigation valid", () => {
		const markdown =
			"## Review ready\n\n**Build passed** with `bun test`.\n\n- Check layout\n- Ship the fix\n\n[Details](https://example.test)\n\n![tracking](https://example.test/pixel)\n\n<script>alert(1)</script>";

		const view = renderView({
			data: {
				...data,
				attention: { requests: [], hasMore: false },
				entries: data.entries.map((entry) => ({ ...entry, preview: markdown })),
			},
		});

		expect(within(feed()).getAllByRole("heading", { name: "Review ready" })).toHaveLength(2);
		expect(feed().querySelectorAll("strong")).toHaveLength(2);
		expect(feed().querySelectorAll("code")).toHaveLength(2);
		expect(within(feed()).getAllByText("Check layout")).toHaveLength(2);
		expect(view.container.querySelector("script, img, a a")).toBeNull();
		expect(feed().querySelector('a[href="https://example.test"]')).toBeNull();
		expect(within(feed()).getByRole("link", { name: /View conversation/ })).toHaveAttribute(
			"href",
			"/dashboard/chats?chat=chat-1",
		);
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
	it.each(["history", "live"])(
		"keeps the visible card at the same viewport offset after %s inserts above it",
		(mode) => {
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
			const previousTop = Number.parseFloat(row.style.getPropertyValue("--virtual-y")) - scroller.scrollTop;
			const scrollTo = vi.mocked(scroller.scrollTo);
			scrollTo.mockClear();

			const inserted = {
				...entries[1],
				id: "interleaving",
				source: { id: "extra-chat", kind: "chat" as const, name: "Older chat" },
				occurredAt: mode === "live" ? "2026-09-16T12:00:00.000Z" : "2026-09-13T12:00:00.000Z",
				preview: "Inserted history",
			};

			view.rerender(
				<ActivityView
					{...view.props}
					data={{ ...snapshot, entries: mode === "history" ? [...entries, inserted] : entries }}
					chatUpdates={mode === "live" ? [inserted] : []}
				/>,
			);
			const scroll = scrollTo.mock.calls.at(-1)![0] as ScrollToOptions;
			expect(scroll.top).toBeGreaterThan(600);
			const nextRow = within(feed()).getByText("Card 5").closest("li")!;
			expect(Number.parseFloat(nextRow.style.getPropertyValue("--virtual-y")) - scroll.top!).toBe(previousTop);
		},
	);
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
		expect(screen.getByLabelText("Loading activity")).toBeInTheDocument();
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

describe("inline Activity expansion", () => {
	it("loads full chat text alongside setup, retains navigation, and collapses back to the preview", async () => {
		const user = userEvent.setup();

		const fetch = vi
			.fn()
			.mockResolvedValue(
				Response.json({ content: "**Full message** past the cutoff. [Reference](https://example.test/reference)" }),
			);

		vi.stubGlobal("fetch", fetch);
		renderView({
			setup: checklist,
			data: {
				...data,
				entries: [{ ...data.entries[1], preview: "Short preview", truncated: true }],
				attention: { requests: [], hasMore: false },
			},
		});
		expect(fetch).not.toHaveBeenCalled();
		const expand = within(feed()).getByRole("button", { name: "Expand" });
		expect(expand).toHaveAttribute("aria-expanded", "false");
		expect(expand.closest("a")).toBeNull();
		await user.click(expand);
		expect(await within(feed()).findByText("Full message")).toBeInTheDocument();
		expect(String(fetch.mock.calls[0][0])).toContain("/api/activity/chats/chat-1/message?entryId=msg-1");
		expect(within(feed()).getByRole("link", { name: "Reference" })).toHaveAttribute(
			"href",
			"https://example.test/reference",
		);
		expect(within(feed()).getByRole("link", { name: /View conversation/ })).toHaveAttribute(
			"href",
			"/dashboard/chats?chat=chat-1",
		);
		const collapse = within(feed()).getByRole("button", { name: "Collapse" });
		expect(collapse).toHaveAttribute("aria-expanded", "true");
		expect(document.getElementById(collapse.getAttribute("aria-controls")!)).toHaveTextContent("Full message");
		await user.click(collapse);
		expect(within(feed()).getByText("Short preview")).toBeInTheDocument();
		expect(within(feed()).queryByText("Full message")).not.toBeInTheDocument();
		expect(within(feed()).getByRole("button", { name: "Expand" })).toHaveFocus();
		expect(within(feed()).getByRole("list", { name: "Setup checklist" })).toBeInTheDocument();
	});

	it("expands swarm text through the existing post endpoint without nesting a button or link in the card link", async () => {
		const user = userEvent.setup();

		const fetch = vi
			.fn()
			.mockResolvedValue(
				Response.json({ post: { body: "Full swarm post with [reference](https://example.test)" } }),
			);

		vi.stubGlobal("fetch", fetch);

		const view = renderView({
			data: {
				...data,
				entries: [{ ...data.entries[0], truncated: true }],
				attention: { requests: [], hasMore: false },
			},
		});

		await user.click(within(feed()).getByRole("button", { name: "Expand" }));
		expect(await within(feed()).findByText(/Full swarm post/)).toBeInTheDocument();
		expect(String(fetch.mock.calls[0][0])).toContain("/api/swarms/swarm-1/posts/post-1");
		expect(view.container.querySelector("a a, a button")).toBeNull();
		expect(within(feed()).getByRole("link", { name: /Open swarm post/ })).toHaveAttribute(
			"href",
			"/dashboard/swarms/swarm-1?post=post-1",
		);
	});

	it("keeps previews on a failed read and retries explicitly", async () => {
		const user = userEvent.setup();

		const fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 }))
			.mockResolvedValueOnce(Response.json({ content: "Recovered full text" }));

		vi.stubGlobal("fetch", fetch);
		renderView({
			data: {
				...data,
				entries: [{ ...data.entries[1], preview: "Retained preview", truncated: true }],
				attention: { requests: [], hasMore: false },
			},
		});
		await user.click(within(feed()).getByRole("button", { name: "Expand" }));
		expect(await within(feed()).findByRole("alert")).toHaveTextContent("Full text could not be loaded.");
		expect(within(feed()).getByText("Retained preview")).toBeInTheDocument();
		await user.click(within(feed()).getByRole("button", { name: "Try again" }));
		expect(await within(feed()).findByText("Recovered full text")).toBeInTheDocument();
	});

	it("only offers expansion when the preview is clipped, and does not fetch text already present", async () => {
		const user = userEvent.setup();
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(0);

		const view = renderView({
			data: { ...data, entries: [data.entries[1]], attention: { requests: [], hasMore: false } },
		});

		expect(within(feed()).queryByRole("button", { name: "Expand" })).not.toBeInTheDocument();
		height.mockReturnValue(300);
		view.rerender(
			<ActivityView
				{...view.props}
				chatUpdates={[
					{
						...data.entries[1],
						id: "multiline",
						preview: "## More lines\n\n- one\n- two\n- three",
						occurredAt: "2026-09-15T14:00:00.000Z",
					},
				]}
			/>,
		);
		await user.click(within(feed()).getByRole("button", { name: "Expand" }));
		expect(within(feed()).getByRole("heading", { name: "More lines" })).toBeInTheDocument();
		expect(fetch).not.toHaveBeenCalled();
		await user.click(within(feed()).getByRole("button", { name: "Collapse" }));
		expect(within(feed()).getByRole("button", { name: "Expand" })).toHaveAttribute("aria-expanded", "false");
	});
});
