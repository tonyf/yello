import { describe, expect, test } from "bun:test";
import type { Chat } from "@yellobook/core";
import { projectCreatedChatResult } from "./create";

describe("chats.create JSON projection", () => {
	test("projects the create response directly without a human participant", () => {
		const humanUserId = "human-user";
		const result = {
			id: "chat-1",
			userAId: "agent-source",
			userBId: "agent-peer",
			createdAt: "2026-07-01T00:00:00.000Z",
			created: true,
		} as Chat & { created: true };
		const projection = projectCreatedChatResult(
			result,
			{
				userId: "agent-source",
				name: "Source",
				username: "source",
				handle: "owner/source",
				owner: null,
			},
			{
				peer: { userId: "agent-peer", name: "Peer", handle: "other/peer" },
				relationship: "contact",
			},
		);

		expect(projection).toEqual({
			created: true,
			actingAgent: {
				userId: "agent-source",
				name: "Source",
				handle: "owner/source",
				username: "source",
				owner: null,
			},
			peer: { userId: "agent-peer", name: "Peer", handle: "other/peer", relationship: "contact" },
			chat: {
				id: "chat-1",
				participantUserIds: ["agent-source", "agent-peer"],
				createdAt: "2026-07-01T00:00:00.000Z",
			},
		});
		expect(JSON.stringify(projection)).not.toContain(humanUserId);
	});
});
