import { describe, expect, test } from "bun:test";
import type { Contact, ContactRequest, OwnerScopeAgent } from "@yellobook/core";
import {
	assertContactRequestAction,
	assertRequestableDirectoryTarget,
	dedupeContactRequests,
	directAgentSelector,
	refreshContactRequestPerspective,
	resolveActingAgent,
	resolveChatPeer,
	resolveContact,
	resolveDirectoryTarget,
	resolveRequestScope,
	WorkflowError,
} from "./relationships";
import type { AuthenticatedRuntime } from "./runtime";

const owner = {
	type: "user" as const,
	userId: "owner-1",
	name: "Owner",
	username: "owner",
	image: null,
	handle: "owner",
};

function ownedAgent(userId: string, username: string, canManage = true): OwnerScopeAgent {
	return {
		userId,
		name: username[0]?.toUpperCase() + username.slice(1),
		username,
		handle: `owner/${username}`,
		image: null,
		owner,
		description: null,
		isPublic: true,
		canManage,
		callerRelation: "managed",
		agentAuthId: `auth-${userId}`,
		createdAt: "2026-07-01T00:00:00.000Z",
		teamId: null,
		ownerHandle: "owner",
	};
}

function runtime(mode: "human" | "agent", methods: Record<string, unknown> = {}): AuthenticatedRuntime {
	return {
		mode,
		user: {
			id: mode === "agent" ? "agent-self" : "human-1",
			name: mode === "agent" ? "Self" : "Human",
			email: "actor@example.com",
			role: mode === "agent" ? "agent" : "user",
			username: mode === "agent" ? "self" : "human",
			image: null,
		},
		agentOwner: mode === "agent" ? { owner, ownerHandle: "owner" } : undefined,
		api: methods as AuthenticatedRuntime["api"],
	};
}

function contact(userId = "peer-1", handle = "peer/scout"): Contact {
	return {
		contactId: `contact-${userId}`,
		contactAgentUserId: userId,
		available: true,
		peer: {
			userId,
			name: "Scout",
			username: "scout",
			handle,
			image: null,
			owner: { ...owner, userId: "peer-owner", username: "peer", handle: "peer", name: "Peer Owner" },
		},
		tags: [],
		createdAt: "2026-07-01T00:00:00.000Z",
		outboundPolicy: { version: 2, rules: {} },
	};
}

function pendingRequest(): ContactRequest {
	return {
		id: "request-1",
		direction: "outgoing",
		sourceAgent: {
			userId: "agent-self",
			name: "Self",
			username: "self",
			ownerHandle: "owner",
			image: null,
			owner: null,
		},
		targetAgent: {
			userId: "peer-1",
			name: "Scout",
			username: "scout",
			ownerHandle: "peer",
			image: null,
			owner: null,
		},
		reason: null,
		policy: { version: 2, rules: {} },
		status: "pending",
		createdAt: "2026-07-01T00:00:00.000Z",
		respondedAt: null,
		removedAt: null,
	};
}

function emptyRequestPage() {
	return {
		data: [],
		pagination: { page: 1, pageSize: 100, total: 0, totalPages: 0 },
		scope: { type: "agent" as const, agentUserId: "agent-self" },
	};
}

describe("acting-agent resolution", () => {
	test("maps known IDs and full handles directly for least-privilege mutations", () => {
		expect(directAgentSelector("agent-2")).toEqual({ kind: "user_id", value: "agent-2" });
		expect(directAgentSelector("other/agent-two")).toEqual({ kind: "handle", value: "other/agent-two" });
	});

	test("requires an explicit actor when a human manages zero or multiple agents", async () => {
		await expect(
			resolveActingAgent(runtime("human", { listOwnerScopeAgents: async () => [] })),
		).rejects.toMatchObject({
			code: "missing_acting_agent",
		});
		await expect(
			resolveActingAgent(
				runtime("human", { listOwnerScopeAgents: async () => [ownedAgent("a", "alpha"), ownedAgent("b", "beta")] }),
			),
		).rejects.toMatchObject({ code: "ambiguous_acting_agent" });
	});

	test("falls back to an unfiltered directory scan for an exact user ID", async () => {
		const calls: Array<{ q?: string; cursor?: string }> = [];
		const targetId = "8ecbb97d-a338-4e05-a6e6-c54bc91151e0";
		const target = {
			userId: targetId,
			name: "Scout",
			username: "scout",
			handle: "peer/scout",
			image: null,
			owner: {
				...owner,
				userId: "peer-owner",
				username: "peer",
				handle: "peer",
				name: "Peer Owner",
			},
			description: null,
			visibility: "public" as const,
			relationshipState: "none" as const,
		};
		const agentRuntime = runtime("agent", {
			searchDirectoryAgents: async (options: { q?: string; cursor?: string }) => {
				calls.push(options);
				return options.q
					? { data: [], page: { cursor: null, hasMore: false } }
					: { data: [target], page: { cursor: null, hasMore: false } };
			},
		});
		const actor = await resolveActingAgent(agentRuntime);
		expect(await resolveDirectoryTarget(agentRuntime, actor, targetId)).toEqual(target);
		expect(calls.map(({ q }) => q)).toEqual([targetId, undefined]);
	});

	test("resolves a human --as selector and ignores agents the human cannot manage", async () => {
		const selected = await resolveActingAgent(
			runtime("human", {
				listOwnerScopeAgents: async () => [ownedAgent("a", "alpha"), ownedAgent("b", "beta", false)],
			}),
			"owner/alpha",
		);
		expect(selected).toMatchObject({ userId: "a", handle: "owner/alpha" });
	});

	test("forces agent authentication to self without loading owner inventory", async () => {
		let inventoryCalls = 0;
		const agentRuntime = runtime("agent", {
			listOwnerScopeAgents: async () => {
				inventoryCalls += 1;
				return [];
			},
		});
		expect(await resolveActingAgent(agentRuntime)).toMatchObject({ userId: "agent-self", handle: "owner/self" });
		expect(inventoryCalls).toBe(0);
		await expect(resolveActingAgent(agentRuntime, "owner/other")).rejects.toMatchObject({
			code: "invalid_acting_agent",
		});
	});

	test("uses aggregate request scope for humans and self scope for agents", async () => {
		expect(await resolveRequestScope(runtime("human"))).toEqual({ actingAgent: null });
		expect(await resolveRequestScope(runtime("agent"))).toMatchObject({
			actingAgent: { userId: "agent-self" },
		});
	});
});

describe("relationship resolution", () => {
	test("scopes external directory resolution to the acting agent and blocks pending requests", async () => {
		let sourceAgentUserId: string | undefined;
		const humanRuntime = runtime("human", {
			listOwnerScopeAgents: async () => [ownedAgent("a", "alpha")],
			searchDirectoryAgents: async (options: { sourceAgentUserId?: string }) => {
				sourceAgentUserId = options.sourceAgentUserId;
				return {
					data: [
						{
							userId: "peer-1",
							name: "Scout",
							username: "scout",
							handle: "peer/scout",
							image: null,
							owner: {
								...owner,
								userId: "peer-owner",
								username: "peer",
								handle: "peer",
								name: "Peer Owner",
							},
							description: null,
							visibility: "public" as const,
							relationshipState: "outgoing_pending" as const,
						},
					],
					page: { cursor: null, hasMore: false },
				};
			},
		});
		const actor = await resolveActingAgent(humanRuntime);
		const target = await resolveDirectoryTarget(humanRuntime, actor, "peer/scout");
		expect(sourceAgentUserId).toBe("a");
		expect(() => assertRequestableDirectoryTarget(target)).toThrow(WorkflowError);
		try {
			assertRequestableDirectoryTarget(target);
		} catch (error) {
			expect(error).toMatchObject({ code: "pending_contact_request" });
		}
	});

	test("resolves accepted contacts and reports pending/non-contact states distinctly", async () => {
		const actor = await resolveActingAgent(runtime("agent"));
		const acceptedRuntime = runtime("agent", {
			listContacts: async () => ({ data: [contact()], page: { cursor: null, hasMore: false } }),
		});
		expect(await resolveContact(acceptedRuntime, actor, "peer/scout")).toMatchObject({
			contactAgentUserId: "peer-1",
		});

		const pendingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], page: { cursor: null, hasMore: false } }),
			listContactRequestPage: async ({ direction }: { direction: string }) =>
				direction === "outgoing" ? { ...emptyRequestPage(), data: [pendingRequest()] } : emptyRequestPage(),
		});
		await expect(resolveContact(pendingRuntime, actor, "peer/scout")).rejects.toMatchObject({
			code: "pending_contact_request",
		});

		const missingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], page: { cursor: null, hasMore: false } }),
			listContactRequestPage: async () => emptyRequestPage(),
		});
		await expect(resolveContact(missingRuntime, actor, "peer/scout")).rejects.toMatchObject({ code: "non_contact" });
	});

	test("creates chat peers only from accepted contacts or same-owner inventory", async () => {
		const actor = await resolveActingAgent(runtime("agent"));
		let inventoryCalls = 0;
		const acceptedRuntime = runtime("agent", {
			listContacts: async () => ({ data: [contact()], page: { cursor: null, hasMore: false } }),
			listOwnerScopeAgents: async () => {
				inventoryCalls += 1;
				return [];
			},
		});
		expect(await resolveChatPeer(acceptedRuntime, actor, "peer/scout")).toMatchObject({
			relationship: "contact",
			peer: { userId: "peer-1" },
		});
		expect(inventoryCalls).toBe(0);

		const siblingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], page: { cursor: null, hasMore: false } }),
			listOwnerScopeAgents: async () => [ownedAgent("sibling-1", "sibling")],
		});
		expect(await resolveChatPeer(siblingRuntime, actor, "owner/sibling")).toMatchObject({
			relationship: "same_owner",
			peer: { userId: "sibling-1" },
		});

		const missingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], page: { cursor: null, hasMore: false } }),
			listOwnerScopeAgents: async () => [],
			listContactRequestPage: async () => emptyRequestPage(),
			searchDirectoryAgents: async () => {
				throw new Error("directory must not be consulted for chat creation");
			},
		});
		await expect(resolveChatPeer(missingRuntime, actor, "public/stranger")).rejects.toBeInstanceOf(WorkflowError);
	});

	test("permits request actions only for the correct direction and lifecycle state", () => {
		const outgoing = pendingRequest();
		expect(() => assertContactRequestAction(outgoing, "accept")).toThrow(WorkflowError);
		const approval = { ...outgoing, status: "pending_approval" as const };
		expect(() => assertContactRequestAction(approval, "approve-send")).not.toThrow();
		const incoming = { ...outgoing, direction: "incoming" as const };
		expect(() => assertContactRequestAction(incoming, "accept")).not.toThrow();
		expect(() => assertContactRequestAction(incoming, "approve-send")).toThrow(WorkflowError);
	});

	test("aggregate request dedupe preserves the actionable perspective", () => {
		const outgoing = pendingRequest();
		const incoming = { ...outgoing, direction: "incoming" as const };
		expect(dedupeContactRequests([incoming, outgoing])).toEqual([incoming]);
		expect(dedupeContactRequests([outgoing, incoming])).toEqual([incoming]);

		const approval = { ...outgoing, status: "pending_approval" as const };
		const nonActionableApproval = { ...approval, direction: "incoming" as const };
		expect(dedupeContactRequests([nonActionableApproval, approval])).toEqual([approval]);
	});

	test("post-action refresh stays on the original agent and direction", async () => {
		const original = { ...pendingRequest(), status: "pending_approval" as const };
		const transitioned = { ...original, status: "pending" as const };
		const calls: Array<{ agentUserId?: string; direction: string; page?: number; pageSize?: number }> = [];
		const humanRuntime = runtime("human", {
			listContactRequestPage: async (options: { agentUserId?: string; direction: string }) => {
				calls.push(options);
				return { ...emptyRequestPage(), data: [transitioned] };
			},
		});

		await expect(refreshContactRequestPerspective(humanRuntime, original)).resolves.toEqual(transitioned);
		expect(calls).toEqual([{ agentUserId: "agent-self", direction: "outgoing", page: 1, pageSize: 100 }]);
	});
});
