import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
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
		isFetching: false,
		window: "1h",
		onWindow: vi.fn(),
		autoRefresh: true,
		onAutoRefresh: vi.fn(),
		onRefresh: vi.fn(),
		...overrides,
	};

	return { ...render(<ActivityView {...props} />), props };
}

const feed = () => screen.getByRole("list", { name: "Recent messages" });

describe("Activity interactions", () => {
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
		await user.click(within(feed()).getByRole("button", { name: /Read post/ }));
		const preview = screen.getByRole("dialog", { name: "Message preview" });
		expect(within(preview).getByRole("link", { name: "Open conversation" })).toHaveAttribute("data-slot", "button");
		expect(within(preview).getByText("Shared milestone")).toBeVisible();
		expect(within(preview).getByRole("link", { name: "Open conversation" })).toHaveAttribute(
			"href",
			"/dashboard/swarms/swarm-1",
		);
		expect(within(preview).queryByRole("button", { name: /approve|send/i })).not.toBeInTheDocument();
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
		expect(screen.getByText("Activity could not refresh")).toBeVisible();
		expect(screen.queryByText("No messages in this period")).not.toBeInTheDocument();
	});
	it("connects refresh and period controls", async () => {
		const user = userEvent.setup();
		const { props } = renderView();
		await user.click(screen.getByRole("button", { name: "Refresh" }));
		expect(props.onRefresh).toHaveBeenCalledOnce();
		await user.click(screen.getByRole("button", { name: "Auto refresh" }));
		expect(props.onAutoRefresh).toHaveBeenCalledOnce();
		await user.click(screen.getByRole("radio", { name: "7 days" }));
		expect(props.onWindow).toHaveBeenCalledWith("7d");
		await user.click(screen.getByRole("combobox", { name: "Activity time period" }));
		await user.click(screen.getByRole("option", { name: "24 hours" }));
		expect(props.onWindow).toHaveBeenCalledWith("24h");
	});
});
