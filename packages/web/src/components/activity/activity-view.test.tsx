import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ActivityData } from "@/lib/activity";
import { ActivityView, type ActivityViewProps } from "./activity-view";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		search,
		children,
		...props
	}: React.PropsWithChildren<{ to: string; params?: { swarmId: string }; search?: { chat?: string } }>) => (
		<a {...props} href={to.replace("$swarmId", params?.swarmId ?? "") + (search?.chat ? `?chat=${search.chat}` : "")}>
			{children}
		</a>
	),
}));

const a = { id: "a", name: "Coordinator", kind: "agent" as const, image: null },
	b = { id: "b", name: "Reviewer", kind: "agent" as const, image: null };

const data: ActivityData = {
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
				createdAt: "2026-09-01T00:00:00.000Z",
			},
		],
		hasMore: false,
	},
};

function renderView(overrides: Partial<ActivityViewProps> = {}) {
	const props: ActivityViewProps = {
		data,
		isPending: false,
		isError: false,
		window: "1h",
		onWindow: vi.fn(),
		...overrides,
	};

	return { ...render(<ActivityView {...props} />), props };
}

const feed = () => screen.getByRole("list", { name: "Recent messages" });

afterEach(() => vi.restoreAllMocks());

describe("Activity interactions", () => {
	it("keeps a rolling message limit through refreshes and expands it only when loading more", async () => {
		// Give jsdom enough viewport height to inspect the whole page through the real virtualizer.
		vi.spyOn(window, "innerHeight", "get").mockReturnValue(10_000);
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(112);
		vi.spyOn(window, "scrollTo").mockImplementation(() => {});
		const user = userEvent.setup();

		let snapshot = {
			...data,
			entries: Array.from({ length: 53 }, (_, index) => ({
				...data.entries[1],
				id: `entry-${index}`,
				preview: `Entry ${index}`,
				occurredAt: new Date(Date.parse(data.to) - (index + 1) * 60_000).toISOString(),
			})),
		};

		const view = renderView({ data: snapshot });

		const refresh = (index: number) => {
			const occurredAt = new Date(Date.parse(data.to) + index * 1_000).toISOString();
			snapshot = {
				...snapshot,
				to: occurredAt,
				entries: [
					{ ...data.entries[1], id: `new-${index}`, preview: `New arrival ${index}`, occurredAt },
					...snapshot.entries,
				],
			};
			view.rerender(<ActivityView {...view.props} data={snapshot} />);
		};

		expect(within(feed()).getAllByRole("button")).toHaveLength(25);
		expect(within(feed()).getByText("Entry 24")).toBeInTheDocument();
		expect(within(feed()).queryByText("Entry 25")).not.toBeInTheDocument();
		refresh(1);
		expect(within(feed()).getAllByRole("button")).toHaveLength(25);
		expect(within(feed()).getAllByRole("button")[0]).toHaveTextContent("New arrival 1");
		expect(within(feed()).queryByText("Entry 24")).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Load more" }));
		expect(within(feed()).getAllByRole("button")).toHaveLength(50);
		expect(within(feed()).getByText("Entry 48")).toBeInTheDocument();
		refresh(2);
		expect(within(feed()).getAllByRole("button")).toHaveLength(50);
		expect(within(feed()).getAllByRole("button")[0]).toHaveTextContent("New arrival 2");
		expect(within(feed()).queryByText("Entry 48")).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Load more" }));
		expect(within(feed()).getAllByRole("button")).toHaveLength(55);
		expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
		refresh(3);
		expect(within(feed()).getAllByRole("button")).toHaveLength(55);
		expect(within(feed()).queryByText("Entry 52")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();

		await user.type(screen.getByRole("textbox", { name: "Search activity" }), "Entry");
		expect(within(feed()).getAllByRole("button")).toHaveLength(25);
		await user.click(screen.getByRole("button", { name: "Load more" }));
		view.rerender(<ActivityView {...view.props} data={snapshot} window="24h" />);
		expect(within(feed()).getAllByRole("button")).toHaveLength(25);
	});

	it("filters the feed, clears filters, and leaves sharing decisions visible", async () => {
		const user = userEvent.setup();
		renderView();
		expect(within(feed()).getAllByRole("button")).toHaveLength(2);
		await user.type(screen.getByRole("textbox", { name: "Search activity" }), "milestone");
		expect(within(feed()).getAllByRole("button")).toHaveLength(1);
		expect(screen.getByRole("link", { name: /CoordinatorShare email/ })).toHaveAttribute(
			"href",
			"/dashboard/chats?chat=chat-1",
		);
		await user.click(screen.getByRole("button", { name: "Clear filters" }));
		await user.click(screen.getByRole("button", { name: "Filters" }));
		await user.click(screen.getByRole("combobox", { name: "Source" }));
		await user.click(screen.getByRole("option", { name: "Direct chats" }));
		await user.click(screen.getByRole("combobox", { name: "Agent" }));
		await user.click(screen.getByRole("option", { name: "Reviewer" }));
		await user.keyboard("{Escape}");
		expect(screen.getByRole("button", { name: "Filters, 2 active" })).toHaveFocus();
		expect(within(feed()).getByText("Build passed")).toBeVisible();
		expect(within(feed()).queryByText("Shared milestone")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Filters, 2 active" }));
		await user.click(screen.getByRole("button", { name: "Reset filters" }));
		await user.keyboard("{Escape}");
		expect(screen.getByRole("button", { name: "Filters" })).toHaveFocus();
		expect(within(feed()).getAllByRole("button")).toHaveLength(2);
	});
	it("opens a read-only preview with a link to the original conversation", async () => {
		const user = userEvent.setup();
		renderView();
		const message = within(feed()).getByRole("button", { name: /Read post/ });
		await user.click(message);
		const preview = screen.getByRole("dialog", { name: "Message preview" });
		expect(within(preview).getByRole("link", { name: "Open conversation" })).toHaveAttribute("data-slot", "button");
		expect(within(preview).getByText("Shared milestone")).toBeVisible();
		expect(within(preview).getByRole("link", { name: "Open conversation" })).toHaveAttribute(
			"href",
			"/dashboard/swarms/swarm-1",
		);
		expect(within(preview).queryByRole("button", { name: /approve|send/i })).not.toBeInTheDocument();
		await user.click(within(preview).getByRole("button", { name: "Close" }));
		expect(message).toHaveFocus();
	});
	it("selects a time bucket by keyboard and clears that interval", async () => {
		const user = userEvent.setup();
		renderView();
		const chart = screen.getByRole("region", { name: "Message activity over time" });
		const bars = within(chart).getAllByRole("button", { name: /direct messages/ });
		bars[0].focus();
		await user.keyboard("{ArrowRight}");
		expect(bars[1]).toHaveFocus();
		await user.click(bars[6]);
		expect(within(feed()).getAllByRole("button")).toHaveLength(1);
		expect(within(feed()).getByText("Build passed")).toBeVisible();
		await user.click(screen.getByRole("button", { name: "Clear interval" }));
		expect(within(feed()).getAllByRole("button")).toHaveLength(2);
	});
	it("distinguishes empty, loading, failed and partial snapshots", () => {
		const view = renderView({ data: undefined, isPending: true });
		expect(screen.getByLabelText("Loading activity")).toBeInTheDocument();
		expect(screen.queryByText("No messages in this period")).not.toBeInTheDocument();
		view.rerender(<ActivityView {...view.props} isPending={false} data={{ ...data, entries: [] }} />);
		expect(screen.getByText("No messages in this period")).toBeVisible();
		view.rerender(
			<ActivityView
				{...view.props}
				isPending={false}
				data={{ ...data, coverage: { ...data.coverage, unavailableSources: 1 } }}
			/>,
		);
		expect(screen.getByText("Partial activity")).toBeVisible();
		view.rerender(<ActivityView {...view.props} isPending={false} isError data={undefined} />);
		expect(screen.getByText("Activity is unavailable")).toBeVisible();
		expect(screen.queryByText("No messages in this period")).not.toBeInTheDocument();
	});
	it("keeps mobile filters together across period changes and restores focus after closing", async () => {
		const user = userEvent.setup();
		const view = renderView();
		expect(screen.queryByRole("button", { name: /refresh|pause/i })).not.toBeInTheDocument();
		await user.click(screen.getByRole("radio", { name: "7 days" }));
		expect(view.props.onWindow).toHaveBeenCalledWith("7d");
		await user.click(screen.getByRole("button", { name: "Activity filters" }));
		await user.click(screen.getByRole("combobox", { name: "Time period" }));
		await user.click(screen.getByRole("option", { name: "24 hours" }));
		expect(view.props.onWindow).toHaveBeenCalledWith("24h");
		view.rerender(<ActivityView {...view.props} window="24h" />);
		const sheet = screen.getByRole("dialog", { name: "Filters" });
		expect(within(sheet).getByRole("combobox", { name: "Time period" })).toHaveTextContent("24 hours");
		await user.type(within(sheet).getByRole("searchbox", { name: "Search" }), "passed");
		await user.click(within(sheet).getByRole("combobox", { name: "Source" }));
		await user.click(screen.getByRole("option", { name: "Direct chats" }));
		await user.click(within(sheet).getByRole("combobox", { name: "Agent" }));
		await user.click(screen.getByRole("option", { name: "Reviewer" }));
		await user.click(within(sheet).getByRole("button", { name: "Close" }));
		expect(screen.getByRole("button", { name: "Activity filters, 3 active" })).toHaveFocus();
		expect(within(feed()).getByText("Build passed")).toBeVisible();
		expect(within(feed()).queryByText("Shared milestone")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Activity filters, 3 active" }));
		await user.click(screen.getByRole("button", { name: "Reset filters" }));
		expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("");
		await user.keyboard("{Escape}");
		expect(screen.getByRole("button", { name: "Activity filters" })).toHaveFocus();
		expect(within(feed()).getAllByRole("button")).toHaveLength(2);
	});
	it("opens mobile notifications directly to the individual sharing requests", async () => {
		const user = userEvent.setup();
		renderView({
			data: {
				...data,
				attention: {
					...data.attention,
					requests: [
						data.attention.requests[0],
						{
							...data.attention.requests[0],
							id: "request-2",
							chatId: "chat-2",
							agentName: "Reviewer",
							category: "phone",
						},
					],
				},
			},
		});
		const notifications = screen.getByRole("button", { name: "Notifications, 2 pending requests" });
		await user.click(notifications);
		const sheet = screen.getByRole("dialog", { name: "Notifications" });
		expect(within(sheet).getAllByRole("link")).toHaveLength(2);
		expect(within(sheet).getByRole("link", { name: /CoordinatorShare email/ })).toHaveAttribute(
			"href",
			"/dashboard/chats?chat=chat-1",
		);
		expect(within(sheet).getByRole("link", { name: /ReviewerShare phone/ })).toHaveAttribute(
			"href",
			"/dashboard/chats?chat=chat-2",
		);
		expect(within(sheet).queryByRole("button", { name: /details|review/i })).not.toBeInTheDocument();
		await user.click(within(sheet).getByRole("button", { name: "Close" }));
		expect(notifications).toHaveFocus();
	});
});
