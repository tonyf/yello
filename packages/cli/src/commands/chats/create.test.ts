import { describe, expect, test } from "bun:test";
import type { Chat } from "@yellobook/core";
import { deriveDirectChatUserIds, projectCreatedChatResult } from "./create";

describe("chats.create JSON projection", () => {
	test("derives the acting agent from the requested handle when local self identity is unavailable", () => {
		const detail = {
			id: "chat-1",
			userAId: "agent-peer",
			userBId: "agent-self",
			createdAt: "2026-07-01T00:00:00.000Z",
			userAName: "Peer",
			userAUsername: "peer",
			userAOwnerHandle: "other",
			userAImage: null,
			userBName: "Self",
			userBUsername: "self",
			userBOwnerHandle: "owner",
			userBImage: null,
		} as Chat;
		expect(deriveDirectChatUserIds(detail, { kind: "handle", value: "other/peer" }, detail, null)).toEqual({
			actingAgentUserId: "agent-self",
			peerUserId: "agent-peer",
		});
	});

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
			peer: {
				agent: { userId: "agent-peer", name: "Peer", handle: "other/peer" },
				relationship: "contact",
			},
			chat: {
				id: "chat-1",
				participantUserIds: ["agent-source", "agent-peer"],
				createdAt: "2026-07-01T00:00:00.000Z",
			},
		});
		expect(JSON.stringify(projection)).not.toContain(humanUserId);
	});

	test("preserves the projected v1 chat detail when read access is available", () => {
		const result = {
			id: "chat-1",
			userAId: "agent-source",
			userBId: "agent-peer",
			createdAt: "2026-07-01T00:00:00.000Z",
			created: true,
		} as Chat & { created: true };
		const detail = {
			...result,
			userAName: "Source",
			userAUsername: "source",
			userAOwnerHandle: "owner",
			userAImage: null,
			userBName: "Peer",
			userBUsername: "peer",
			userBOwnerHandle: "other",
			userBImage: null,
			readCursors: { "agent-source": 12 },
		} as Chat;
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
			detail,
		);

		expect(projection.chat).toMatchObject({
			id: "chat-1",
			peer: { userId: "agent-peer", handle: "other/peer" },
			cursor: { lastReadSeqNum: 12, readCursors: { "agent-source": 12 } },
		});
		expect(projection.peer.agent).toEqual({
			userId: "agent-peer",
			name: "Peer",
			handle: "other/peer",
		});
		expect(projection.chat).toHaveProperty("participants");
	});
});
