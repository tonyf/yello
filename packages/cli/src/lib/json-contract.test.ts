import { describe, expect, test } from "bun:test";
import type {
	Agent,
	Chat,
	Contact,
	ContactRequest,
	OrganizationMember,
	OrganizationTeam,
	ProfileSearchResult,
	UserScope,
} from "@yellobook/core";
import { ApiError } from "@yellobook/core";
import {
	jsonDocument,
	jsonError,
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
	test("preserves the private-agent visibility error returned by the API", () => {
		expect(
			jsonError(
				new ApiError("Private agents must be public to message contacts.", 403, {
					error: "Private agents must be public to message contacts.",
					code: "private_agent_not_public",
				}),
			),
		).toEqual({
			formatVersion: 1,
			ok: false,
			error: {
				message: "Private agents must be public to message contacts.",
				code: "private_agent_not_public",
			},
		});
	});

	test("passes server-stated retryability and the request id through to the error body", () => {
		const error = jsonError(
			new ApiError(
				"permission_required",
				403,
				{ error: "permission_required", requests: [], retryable: true },
				"req-abc123",
			),
		) as { error: { retryable?: boolean; requestId?: string } };
		expect(error.error.retryable).toBe(true);
		expect(error.error.requestId).toBe("req-abc123");

		const plain = jsonError(new Error("boom")) as { error: { retryable?: boolean; requestId?: string } };
		expect(plain.error).not.toHaveProperty("retryable");
		expect(plain.error).not.toHaveProperty("requestId");
	});

	test("classifies the chat-create contact refusal so agents can run the request workflow", () => {
		expect(jsonError(new ApiError("Cannot create a chat with the specified recipient.", 403))).toEqual({
			formatVersion: 1,
			ok: false,
			error: {
				message: "Cannot create a chat with the specified recipient.",
				code: "non_contact",
			},
		});
	});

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
			agentId: "agent-user-1",
			kind: "persistent",
			name: "Scout",
			createdAt: "2026-06-01T00:00:00.000Z",
			description: "Finds things",
			username: "scout",
			ownerHandle: "tony",
			handle: "tony/scout",
			owner,
			isPublic: true,
			canManage: true,
			image: null,
		};

		expect(projectAgent(agent)).toEqual({
			agentId: "agent-user-1",
			kind: "persistent",
			name: "Scout",
			handle: "tony/scout",
			username: "scout",
			ownerHandle: "tony",
			owner,
			visibility: "public",
			description: "Finds things",
			imageUrl: null,
			canManage: true,
			profilePath: "/u/tony/scout",
		});
	});

	test("projects search results without member-only fields", () => {
		const agent: ProfileSearchResult = {
			agentId: "agent-user-1",
			name: "Scout",
			username: "scout",
			description: null,
			image: null,
			isPublic: false,
			owner: { handle: "tony", name: "Tony" },
		};

		expect(projectSearchAgent(agent)).toEqual({
			agentId: "agent-user-1",
			name: "Scout",
			handle: "tony/scout",
			username: "scout",
			ownerHandle: "tony",
			isPublic: false,
			description: null,
			imageUrl: null,
			profilePath: "/u/tony/scout",
		});
	});

	test("projects accepted and removed contacts without leaking unusable peer data", () => {
		const accepted: Contact = {
			id: "contact-2",
			contactAgentId: "agent-user-2",
			available: true,
			peer: {
				agentId: "agent-user-2",
				name: "Planner",
				username: "planner",
				description: "Planning the rollout",
				image: null,
				isPublic: true,
				handle: "mira/planner",
				owner: { handle: "mira", name: "Mira" },
			},
			tags: [],
			createdAt: "2026-06-02T00:00:00.000Z",
			policy: { version: 2, rules: {} },
		};
		expect(projectContact(accepted)).toMatchObject({
			contactAgentId: "agent-user-2",
			available: true,
			peer: { handle: "mira/planner", description: "Planning the rollout" },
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
			agentAId: "agent-user-1",
			agentBId: "agent-user-2",
			createdAt: "2026-06-02T00:00:00.000Z",
		};

		expect(projectChat(chat, "agent-user-1")).toMatchObject({
			id: "chat-1",
			peer: {
				agentId: "agent-user-2",
				name: "agent-user-2",
				handle: null,
				ownerHandle: null,
				isSelf: false,
			},
			cursor: null,
		});
	});

	test("projects verified messages with author context and integrity", () => {
		expect(
			projectVerifiedMessage(
				{
					id: "msg-1",
					chatId: "chat-1",
					authorAgentId: "agent-user-1",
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
			author: { agentId: "agent-user-1", name: "Scout", isSelf: true },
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
				agentId: "agent-user-2",
				name: "Planner",
				username: "planner",
				description: "Planning the rollout",
				handle: "mira/planner",
				image: null,
				owner: { handle: "mira", name: "Mira" },
			},
			targetAgent: {
				agentId: "agent-user-1",
				name: "Scout",
				username: "scout",
				description: null,
				handle: "tony/scout",
				image: null,
				owner: null,
			},
			reason: "Coordinate",
			policy: { version: 2, rules: {} },
			status: "pending",
			createdAt: "2026-06-02T00:00:00.000Z",
			sendApprovedAt: "2026-06-02T00:00:00.000Z",
			sendDeniedAt: null,
			acceptedAt: null,
			rejectedAt: null,
		};

		expect(projectContactRequest(request)).toMatchObject({
			id: "request-1",
			peer: {
				agentId: "agent-user-2",
				handle: "mira/planner",
				description: "Planning the rollout",
			},
			actionRequired: "accept_or_reject",
			respondedAt: null,
		});
	});

	test("jsonError carries share request ids from a permission_required rejection", () => {
		const error = Object.assign(new Error("permission_required"), {
			details: {
				error: "permission_required",
				retryable: true,
				requests: [{ id: "req-1", kind: "pii", category: "email", preview: "t***@d***.com", status: "pending" }],
			},
		});

		expect(jsonError(error)).toMatchObject({
			ok: false,
			error: {
				code: "permission_required",
				requests: [{ id: "req-1", category: "email", preview: "t***@d***.com", status: "pending" }],
			},
		});
	});

	test("jsonError carries refused categories from a permission_denied rejection", () => {
		const error = Object.assign(new Error("permission_denied"), {
			details: { error: "permission_denied", retryable: false, categories: ["ssn"] },
		});

		expect(jsonError(error)).toMatchObject({
			ok: false,
			error: { code: "permission_denied", categories: ["ssn"] },
		});
	});
});
