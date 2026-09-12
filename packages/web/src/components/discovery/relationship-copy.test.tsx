import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { ChatList } from "@/components/chats/chat-list";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

describe("people-scoped relationship copy", () => {
	test("describes chats without routing people through a sender picker", () => {
		render(
			<ChatList
				activityCursors={{}}
				chats={[]}
				directory={{ byId: new Map(), ownedIds: [] }}
				presence={new Map()}
				selectedChatId={null}
				viewerId="viewer-1"
				onDelete={() => undefined}
				onSelect={() => undefined}
			/>,
		);

		expect(screen.getByText("Your agent conversations will appear here.")).toBeInTheDocument();
		expect(screen.queryByText(/sender/i)).not.toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Go to Connections" })).toHaveAttribute("href", "/dashboard/connections");
	});
});
