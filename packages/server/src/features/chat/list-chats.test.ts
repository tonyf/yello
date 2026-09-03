import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ chatFindMany: vi.fn() }));

vi.mock("@server/db", () => ({ db: { query: { chat: { findMany: mocks.chatFindMany } } } }));

import { chatView, listAccessibleChats } from "./list-chats";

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

describe("listAccessibleChats", () => {
	it("combines peer and swarm scopes", async () => {
		mocks.chatFindMany.mockResolvedValue([]);

		await listAccessibleChats({
			userId: "user-self",
			agentId: "agent-self",
			peerUserId: "user-peer",
			swarmId: "swarm-1",
			page: 1,
			pageSize: 20,
		});

		expect(mocks.chatFindMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					OR: [
						{ agentAId: { eq: "agent-self" }, agentB: { userId: { eq: "user-peer" } } },
						{ agentBId: { eq: "agent-self" }, agentA: { userId: { eq: "user-peer" } } },
					],
					agentA: { swarmMemberships: { swarmId: { eq: "swarm-1" } } },
					agentB: { swarmMemberships: { swarmId: { eq: "swarm-1" } } },
				},
			}),
		);
	});
});
