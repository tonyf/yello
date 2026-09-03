import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ChatList } from "./chat-list";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

test("links the first-use empty state to Connections", () => {
	render(
		<ChatList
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
