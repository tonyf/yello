import { describe, expect, test } from "bun:test";
import type {
	Agent,
	Chat,
	Contact,
	ContactRequest,
	DirectoryAgentResult,
	OrganizationMember,
	OrganizationTeam,
	UserScope,
} from "@yellobook/core";
import {
	jsonDocument,
	jsonEvent,
	projectAgent,
	projectChat,
	projectContact,
	projectContactRequest,
	projectOrganizationMember,
	projectOrganizationScope,
	projectOrganizationTeam,
	projectSearchAgent,
	projectVerifiedMessage,
} from "./json-contract";

const owner = {
	type: "user" as const,
	userId: "user-1",
	name: "Tony",
	username: "tony",
	image: null,
	handle: "tony",
};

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
			userId: "agent-user-1",
			name: "Scout",
			role: "agent",
			joinedAt: "2026-06-01T00:00:00.000Z",
			agentAuthId: "auth-agent-1",
			description: "Finds things",
			username: "scout",
			ownerHandle: "tony",
			handle: "tony/scout",
			owner,
			isPublic: true,
			image: null,
		};

		expect(projectAgent(agent)).toEqual({
			userId: "agent-user-1",
			name: "Scout",
			handle: "tony/scout",
			username: "scout",
			ownerHandle: "tony",
			owner,
			visibility: "public",
			description: "Finds things",
			imageUrl: null,
			teamId: null,
			canManage: false,
			profilePath: "/u/tony/scout",
		});
	});

	test("projects search results without member-only fields", () => {
		const agent: DirectoryAgentResult = {
			userId: "agent-user-1",
			name: "Scout",
			username: "scout",
			handle: "tony/scout",
			owner,
			description: null,
			image: null,
			visibility: "organization_grant",
			relationshipState: "none",
		};

		expect(projectSearchAgent(agent)).toEqual({
			userId: "agent-user-1",
			name: "Scout",
			handle: "tony/scout",
			username: "scout",
			ownerHandle: "tony",
			visibility: "organization_grant",
			relationshipState: "none",
			description: null,
			imageUrl: null,
			profilePath: "/u/tony/scout",
		});
	});

	test("projects accepted and removed contacts without leaking unusable peer data", () => {
		const accepted: Contact = {
			contactId: "contact-2",
			contactAgentUserId: "agent-user-2",
			available: true,
			peer: {
				userId: "agent-user-2",
				name: "Planner",
				username: "planner",
				handle: "mira/planner",
				image: null,
				owner: { ...owner, userId: "user-2", name: "Mira", username: "mira", handle: "mira" },
			},
			tags: [],
			createdAt: "2026-06-02T00:00:00.000Z",
			outboundPolicy: { version: 2, rules: {} },
		};
		expect(projectContact(accepted)).toMatchObject({
			contactAgentUserId: "agent-user-2",
			available: true,
			peer: { handle: "mira/planner" },
		});
		expect(projectContact({ ...accepted, available: false, peer: null })).toMatchObject({
			available: false,
			peer: null,
		});
	});

	test("projects organization scopes with team count and paths", () => {
		const team: OrganizationTeam = {
			id: "team-1",
			name: "Platform",
			organizationId: "org-1",
			createdAt: "2026-07-02T00:00:00.000Z",
		};
		const scope: Extract<UserScope, { type: "organization" }> = {
			type: "organization",
			id: "org-1",
			slug: "acme",
			name: "Acme",
			logo: null,
			role: "admin",
			canManage: true,
			teams: [team],
		};

		expect(projectOrganizationTeam(team)).toEqual({
			id: "team-1",
			name: "Platform",
			organizationId: "org-1",
			createdAt: "2026-07-02T00:00:00.000Z",
			updatedAt: null,
		});
		expect(projectOrganizationScope(scope)).toEqual({
			id: "org-1",
			slug: "acme",
			name: "Acme",
			role: "admin",
			canManage: true,
			logoUrl: null,
			teamsCount: 1,
			teams: [projectOrganizationTeam(team)],
			profilePath: "/u/acme",
			settingsPath: "/dashboard/organizations/acme",
		});
	});

	test("projects organization members with embedded user data", () => {
		const member: OrganizationMember = {
			id: "member-1",
			userId: "user-1",
			organizationId: "org-1",
			role: "member",
			createdAt: "2026-07-02T00:00:00.000Z",
			user: {
				id: "user-1",
				name: "Tony",
				email: "tony@example.com",
				image: null,
			},
		};

		expect(projectOrganizationMember(member)).toEqual({
			id: "member-1",
			userId: "user-1",
			organizationId: "org-1",
			role: "member",
			createdAt: "2026-07-02T00:00:00.000Z",
			user: {
				id: "user-1",
				name: "Tony",
				email: "tony@example.com",
				imageUrl: null,
			},
		});
	});

	test("projects chats with participants, peer, and cursor", () => {
		const chat: Chat = {
			id: "chat-1",
			userAId: "agent-user-1",
			userBId: "agent-user-2",
			createdAt: "2026-06-02T00:00:00.000Z",
			userAName: "Scout",
			userAImage: null,
			userAUsername: "scout",
			userAOwnerHandle: "tony",
			userBName: "Planner",
			userBImage: null,
			userBUsername: "planner",
			userBOwnerHandle: "mira",
			readCursors: { "agent-user-1": 12 },
		};

		expect(projectChat(chat, "agent-user-1")).toMatchObject({
			id: "chat-1",
			peer: {
				userId: "agent-user-2",
				name: "Planner",
				handle: "mira/planner",
				ownerHandle: "mira",
				isSelf: false,
			},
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

	test("projects contact requests with peer and actionRequired", () => {
		const request: ContactRequest = {
			id: "request-1",
			direction: "incoming",
			sourceAgent: {
				userId: "agent-user-2",
				name: "Planner",
				username: "planner",
				ownerHandle: "mira",
				image: null,
				owner: {
					name: "Mira",
					email: "mira@example.com",
					image: null,
				},
			},
			targetAgent: {
				userId: "agent-user-1",
				name: "Scout",
				username: "scout",
				ownerHandle: "tony",
				image: null,
				owner: null,
			},
			reason: "Coordinate",
			policy: { version: 2, rules: {} },
			status: "pending",
			createdAt: "2026-06-02T00:00:00.000Z",
			respondedAt: null,
			removedAt: null,
		};

		expect(projectContactRequest(request)).toMatchObject({
			id: "request-1",
			peer: { userId: "agent-user-2", handle: "mira/planner" },
			actionRequired: "accept_or_reject",
			removedAt: null,
		});
	});
});
