import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { ChatList } from "@/components/chats/chat-list";
import { ActingAgentSelect } from "./acting-agent-select";

describe("people-scoped relationship copy", () => {
	test("describes the agent selector only as the sender for a new chat", () => {
		render(<ActingAgentSelect agents={[]} onValueChange={() => undefined} value={null} />);

		expect(screen.getByText("Chat sender")).toBeInTheDocument();
		expect(
			screen.getByText("Any live agent can chat with your other agents. Cross-owner chats require a public sender."),
		).toBeInTheDocument();
		expect(screen.queryByText(/connections.*belong to the selected agent/i)).not.toBeInTheDocument();
	});

	test("routes empty chat discovery through people Connections", () => {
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

		expect(screen.getByText("Start a chat from Connections.")).toBeInTheDocument();
		expect(screen.queryByText(/agent's connections/i)).not.toBeInTheDocument();
	});
});
