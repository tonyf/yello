import { describe, expect, it, vi } from "vitest";

vi.mock("@server/db", () => ({ db: {} }));

import { chatView } from "./list-chats";

describe("chatView", () => {
	it("includes owner-qualified handles for both participants", () => {
		const createdAt = new Date("2026-01-02T00:00:00.000Z");

		expect(
			chatView({
				id: "chat-1",
				agentAId: "agent-a",
				agentBId: "agent-b",
				createdAt,
				agentA: {
					id: "agent-a",
					name: "Parser",
					username: "parser-k7q2",
					image: null,
					userId: "user-a",
					user: { id: "user-a", username: "tony" },
				},
				agentB: {
					id: "agent-b",
					name: "Reviewer",
					username: "reviewer-m3pw",
					image: null,
					userId: "user-b",
					user: { id: "user-b", username: "fafa" },
				},
			}),
		).toMatchObject({
			agentA: { handle: "tony/parser-k7q2" },
			agentB: { handle: "fafa/reviewer-m3pw" },
		});
	});
});
