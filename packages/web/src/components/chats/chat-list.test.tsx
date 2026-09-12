import { act, render, screen } from "@testing-library/react";
import { encodeConversationCursor, newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { expect, test, vi } from "vitest";
import { advanceChatLastSeen } from "@/lib/chat-last-seen";
import { ChatList } from "./chat-list";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

test("links the first-use empty state to Connections", () => {
	render(
		<ChatList
			activityCursors={{}}
			chats={[]}
			directory={{ byId: new Map(), ownedIds: [] }}
			onDelete={vi.fn()}
			onSelect={vi.fn()}
			presence={new Map()}
			selectedChatId={null}
			viewerId="viewer-1"
		/>,
	);

	expect(screen.getByText("No chats yet")).toBeInTheDocument();
	expect(screen.getByRole("link", { name: "Go to Connections" })).toHaveAttribute("href", "/dashboard/connections");
});

test("rows render unread cursors and react to reading progress without starting queries", () => {
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
	});

	const a = crypto.randomUUID(),
		b = crypto.randomUUID();

	const chats = [crypto.randomUUID(), crypto.randomUUID()].map((id) => ({
		id,
		agentAId: a,
		agentBId: b,
		storage: null,
		createdAt: new Date(0).toISOString(),
		agentA: { id: a, name: "A", username: "a", userId: "viewer", image: null },
		agentB: { id: b, name: "B", username: "b", userId: "peer", image: null },
	}));

	const chat = chats[1];

	const cursor = encodeConversationCursor({
		v: 2,
		chatId: chat.id,
		fromAgentId: null,
		directions: newDirectionalLayout(chat.id, a, b).directions.map((d) => ({ ...d, position: "1", tail: "1" })),
	});

	try {
		// No QueryClient provider: each row receives activity and only observes local read state.
		render(
			<ChatList
				activityCursors={{ [chat.id]: cursor }}
				chats={chats}
				directory={{ byId: new Map(), ownedIds: [] }}
				onDelete={vi.fn()}
				onSelect={vi.fn()}
				presence={new Map()}
				selectedChatId={chats[0].id}
				viewerId="viewer"
			/>,
		);
		expect(screen.getAllByText("Unread messages")).toHaveLength(1);
		act(() => advanceChatLastSeen("viewer", chat.id, cursor));
		expect(screen.queryByText("Unread messages")).not.toBeInTheDocument();
	} finally {
		vi.unstubAllGlobals();
	}
});
