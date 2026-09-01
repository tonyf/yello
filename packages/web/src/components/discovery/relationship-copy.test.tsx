import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { ChatList } from "@/components/chats/chat-list";

describe("people-scoped relationship copy", () => {
	test("describes chats without routing people through a sender picker", () => {
		render(
			<ChatList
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
		expect(screen.queryByText(/connections|sender/i)).not.toBeInTheDocument();
	});
});
