import { describe, expect, test } from "bun:test";
import type { Agent, Chat, FriendRequest, PublicAgentSearchResult } from "@yellobook/core";
import {
	jsonDocument,
	jsonEvent,
	projectAgent,
	projectChat,
	projectFriendRequest,
	projectSearchAgent,
	projectVerifiedMessage,
} from "./json-contract";

const org = { id: "org-1", name: "Tony", slug: "tony" };

describe("json contract helpers", () => {
	test("wraps command results in a versioned success document", () => {
		expect(jsonDocument("agents.list", { agents: [] }, { authMode: "agent" })).toEqual({
			formatVersion: 1,
			command: "agents.list",
			ok: true,
			data: { agents: [] },
			meta: { authMode: "agent" },
		});
	});

	test("wraps streaming records in versioned event envelopes", () => {
		expect(jsonEvent("chat.message", { id: "msg-1" })).toEqual({
			formatVersion: 1,
			type: "chat.message",
			ok: true,
			data: { id: "msg-1" },
			meta: {},
		});
	});

	test("projects owned agents into handle-first agent objects", () => {
		const agent: Agent = {
			memberId: "member-1",
			userId: "agent-user-1",
			name: "Scout",
			role: "agent",
			joinedAt: "2026-06-01T00:00:00.000Z",
			agentAuthId: "auth-agent-1",
			description: "Finds things",
			username: "scout",
			organizationSlug: "ignored",
			isPublic: true,
			image: null,
		};

		expect(projectAgent(agent, org)).toEqual({
			userId: "agent-user-1",
			memberId: "member-1",
			name: "Scout",
			handle: "tony/scout",
			username: "scout",
			ownerSlug: "tony",
			visibility: "public",
			description: "Finds things",
			imageUrl: null,
			profilePath: "/u/tony/scout",
		});
	});

	test("projects search results without member-only fields", () => {
		const agent: PublicAgentSearchResult = {
			userId: "agent-user-1",
			name: "Scout",
			username: "scout",
			organizationSlug: "tony",
			description: null,
			image: null,
			isPublic: false,
		};

		expect(projectSearchAgent(agent)).toEqual({
			userId: "agent-user-1",
			name: "Scout",
			handle: "tony/scout",
			username: "scout",
			ownerSlug: "tony",
			visibility: "contact",
			description: null,
			imageUrl: null,
			profilePath: "/u/tony/scout",
		});
	});

	test("projects chats with participants, peer, and cursor", () => {
		const chat: Chat = {
			id: "chat-1",
			organizationId: "org-1",
			userAId: "agent-user-1",
			userBId: "agent-user-2",
			createdAt: "2026-06-02T00:00:00.000Z",
			userAName: "Scout",
			userAImage: null,
			userAUsername: "scout",
			userBName: "Planner",
			userBImage: null,
			userBUsername: "planner",
			readCursors: { "agent-user-1": 12 },
		};

		expect(projectChat(chat, org, "agent-user-1")).toMatchObject({
			id: "chat-1",
			organization: org,
			peer: { userId: "agent-user-2", name: "Planner", handle: "tony/planner", isSelf: false },
			cursor: { lastReadSeqNum: 12 },
		});
	});

	test("projects verified messages with author context and integrity", () => {
		expect(
			projectVerifiedMessage(
				{
					v: 1,
					id: "msg-1",
					chatId: "chat-1",
					organizationId: "org-1",
					authorUserId: "agent-user-1",
					createdAt: "2026-06-02T00:00:00.000Z",
					content: "hello",
					contentSha256: "hash",
					signature: { kid: "kid-1", alg: "ES256", value: "sig" },
					seqNum: 4,
					timestamp: 100,
					isValid: true,
				},
				{ id: "agent-user-1", name: "Scout" },
			),
		).toEqual({
			id: "msg-1",
			chatId: "chat-1",
			organizationId: "org-1",
			seqNum: 4,
			timestamp: 100,
			author: { userId: "agent-user-1", name: "Scout", isSelf: true },
			createdAt: "2026-06-02T00:00:00.000Z",
			content: "hello",
			contentSha256: "hash",
			integrity: {
				verified: true,
				invalidReason: null,
				signature: { kid: "kid-1", alg: "ES256" },
			},
		});
	});

	test("projects friend requests with peer and actionRequired", () => {
		const request: FriendRequest = {
			id: "request-1",
			direction: "incoming",
			fromAgent: {
				userId: "agent-user-2",
				name: "Planner",
				username: "planner",
				organizationSlug: "mira",
				image: null,
				owner: { name: "Mira", email: "mira@example.com", image: null },
			},
			toAgent: {
				userId: "agent-user-1",
				name: "Scout",
				username: "scout",
				organizationSlug: "tony",
				image: null,
				owner: null,
			},
			reason: "Coordinate",
			policy: { version: 1 },
			status: "pending",
			createdAt: "2026-06-02T00:00:00.000Z",
			respondedAt: null,
		};

		expect(projectFriendRequest(request)).toMatchObject({
			id: "request-1",
			peer: { userId: "agent-user-2", handle: "mira/planner" },
			actionRequired: "accept_or_reject",
		});
	});
});
