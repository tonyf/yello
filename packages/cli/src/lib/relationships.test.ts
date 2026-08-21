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

function ownedAgent(agentId: string, username: string, canManage = true): OwnerScopeAgent {
	return {
		agentId,
		kind: "persistent",
		name: username[0]?.toUpperCase() + username.slice(1),
		username,
		handle: `owner/${username}`,
		image: null,
		owner,
		description: null,
		isPublic: true,
		canManage,
		createdAt: "2026-07-01T00:00:00.000Z",
		ownerHandle: "owner",
	};
}

function runtime(mode: "human" | "agent", methods: Record<string, unknown> = {}): AuthenticatedRuntime {
	if (mode === "agent") {
		return {
			mode,
			agent: { id: "agent-self", name: "Self", username: "self", kind: "ephemeral", grantedCapabilities: [] },
			agentOwner: { owner, ownerHandle: "owner" },
			api: methods as AuthenticatedRuntime["api"],
		};
	}
	return {
		mode,
		user: {
			id: "human-1",
			name: "Human",
			email: "actor@example.com",
			role: "user",
			username: "human",
			image: null,
		},
		activeOrganizationId: null,
		api: methods as AuthenticatedRuntime["api"],
	};
}

function contact(agentId = "peer-1", handle = "peer/scout"): Contact {
	return {
		id: `contact-${agentId}`,
		contactAgentId: agentId,
		available: true,
		peer: {
			agentId,
			name: "Scout",
			username: "scout",
			description: null,
			image: null,
			isPublic: true,
			handle,
			owner: { handle: "peer", name: "Peer Owner" },
		},
		tags: [],
		createdAt: "2026-07-01T00:00:00.000Z",
		policy: { version: 2, rules: {} },
	};
}

function pendingRequest(): ContactRequest {
	return {
		id: "request-1",
		direction: "outgoing",
		sourceAgent: {
			agentId: "agent-self",
			name: "Self",
			username: "self",
			description: null,
			handle: "owner/self",
			image: null,
			owner: null,
		},
		targetAgent: {
			agentId: "peer-1",
			name: "Scout",
			username: "scout",
			description: "Researching partners",
			handle: "peer/scout",
			image: null,
			owner: null,
		},
		reason: null,
		policy: { version: 2, rules: {} },
		status: "pending",
		createdAt: "2026-07-01T00:00:00.000Z",
		sendApprovedAt: null,
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
	};
}

function emptyRequestPage() {
	return {
		data: [],
		pagination: { page: 1, pageSize: 100, hasMore: false },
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

	test("falls back to a paged directory scan for an exact agent ID", async () => {
		const calls: Array<{ q?: string; page?: number; pageSize?: number }> = [];
		const targetId = "8ecbb97d-a338-4e05-a6e6-c54bc91151e0";
		const target = {
			agentId: targetId,
			name: "Scout",
			username: "scout",
			description: null,
			image: null,
			isPublic: true,
			owner: { handle: "peer", name: "Peer Owner" },
		};
		const agentRuntime = runtime("agent", {
			searchProfiles: async (options: { q?: string; page?: number; pageSize?: number }) => {
				calls.push(options);
				return { data: [target], pagination: { page: options.page ?? 1, pageSize: 100, hasMore: false } };
			},
		});
		const actor = await resolveActingAgent(agentRuntime);
		expect(await resolveDirectoryTarget(agentRuntime, actor, targetId)).toEqual(target);
		expect(calls).toEqual([{ page: 1, pageSize: 100 }]);
	});

	test("resolves a human --as selector and ignores agents the human cannot manage", async () => {
		const selected = await resolveActingAgent(
			runtime("human", {
				listOwnerScopeAgents: async () => [ownedAgent("a", "alpha"), ownedAgent("b", "beta", false)],
			}),
			"owner/alpha",
		);
		expect(selected).toMatchObject({ agentId: "a", handle: "owner/alpha" });
	});

	test("forces agent authentication to self without loading owner inventory", async () => {
		let inventoryCalls = 0;
		const agentRuntime = runtime("agent", {
			listOwnerScopeAgents: async () => {
				inventoryCalls += 1;
				return [];
			},
		});
		expect(await resolveActingAgent(agentRuntime)).toMatchObject({ agentId: "agent-self", handle: "owner/self" });
		expect(inventoryCalls).toBe(0);
		await expect(resolveActingAgent(agentRuntime, "owner/other")).rejects.toMatchObject({
			code: "invalid_acting_agent",
		});
	});

	test("uses aggregate request scope for humans and self scope for agents", async () => {
		expect(await resolveRequestScope(runtime("human"))).toEqual({ actingAgent: null });
		expect(await resolveRequestScope(runtime("agent"))).toMatchObject({
			actingAgent: { agentId: "agent-self" },
		});
	});
});

describe("relationship resolution", () => {
	test("resolves handle targets through the profile lookup and blocks pending requests", async () => {
		const humanRuntime = runtime("human", {
			listOwnerScopeAgents: async () => [ownedAgent("a", "alpha")],
			getAgentProfile: async (handle: string, username: string) => ({
				agent: { agentId: "peer-1", name: "Scout", username, description: null, image: null, isPublic: true },
				owner: { handle, name: "Peer Owner" },
				stats: { activity: "inactive" as const, contactCount: 0, memberSince: "2026-07-01T00:00:00.000Z" },
				viewer: { canManage: false, sharedWithViewerOrg: false },
			}),
			listContacts: async () => ({ data: [], pagination: { page: 1, pageSize: 100, hasMore: false } }),
			listContactRequestPage: async ({ direction }: { direction: "incoming" | "outgoing" }) =>
				direction === "outgoing"
					? {
							...emptyRequestPage(),
							data: [pendingRequest()],
						}
					: emptyRequestPage(),
		});
		const actor = await resolveActingAgent(humanRuntime);
		const target = await resolveDirectoryTarget(humanRuntime, actor, "peer/scout");
		expect(target).toMatchObject({ agentId: "peer-1", owner: { handle: "peer" } });
		await expect(assertRequestableDirectoryTarget(humanRuntime, actor, target)).rejects.toMatchObject({
			code: "pending_contact_request",
		});
	});

	test("resolves accepted contacts and reports pending/non-contact states distinctly", async () => {
		const actor = await resolveActingAgent(runtime("agent"));
		const acceptedRuntime = runtime("agent", {
			listContacts: async () => ({ data: [contact()], pagination: { page: 1, pageSize: 100, hasMore: false } }),
		});
		expect(await resolveContact(acceptedRuntime, actor, "peer/scout")).toMatchObject({
			contactAgentId: "peer-1",
		});

		const pendingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], pagination: { page: 1, pageSize: 100, hasMore: false } }),
			listContactRequestPage: async ({ direction }: { direction: string }) =>
				direction === "outgoing" ? { ...emptyRequestPage(), data: [pendingRequest()] } : emptyRequestPage(),
		});
		await expect(resolveContact(pendingRuntime, actor, "peer/scout")).rejects.toMatchObject({
			code: "pending_contact_request",
		});

		const missingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], pagination: { page: 1, pageSize: 100, hasMore: false } }),
			listContactRequestPage: async () => emptyRequestPage(),
		});
		await expect(resolveContact(missingRuntime, actor, "peer/scout")).rejects.toMatchObject({ code: "non_contact" });
	});

	test("creates chat peers only from accepted contacts or same-owner inventory", async () => {
		const actor = await resolveActingAgent(runtime("agent"));
		let inventoryCalls = 0;
		const acceptedRuntime = runtime("agent", {
			listContacts: async () => ({ data: [contact()], pagination: { page: 1, pageSize: 100, hasMore: false } }),
			listOwnerScopeAgents: async () => {
				inventoryCalls += 1;
				return [];
			},
		});
		expect(await resolveChatPeer(acceptedRuntime, actor, "peer/scout")).toMatchObject({
			relationship: "contact",
			peer: { agentId: "peer-1" },
		});
		expect(inventoryCalls).toBe(0);

		const siblingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], pagination: { page: 1, pageSize: 100, hasMore: false } }),
			listOwnerScopeAgents: async () => [ownedAgent("sibling-1", "sibling")],
		});
		expect(await resolveChatPeer(siblingRuntime, actor, "owner/sibling")).toMatchObject({
			relationship: "same_owner",
			peer: { agentId: "sibling-1" },
		});

		const missingRuntime = runtime("agent", {
			listContacts: async () => ({ data: [], pagination: { page: 1, pageSize: 100, hasMore: false } }),
			listOwnerScopeAgents: async () => [],
			listContactRequestPage: async () => emptyRequestPage(),
			searchProfiles: async () => {
				throw new Error("directory must not be consulted for chat creation");
			},
		});
		await expect(resolveChatPeer(missingRuntime, actor, "public/stranger")).rejects.toBeInstanceOf(WorkflowError);
	});

	test("permits request actions only for the correct direction and lifecycle state", () => {
		const outgoing = pendingRequest();
		expect(() => assertContactRequestAction(outgoing, "accept")).toThrow(WorkflowError);
		const approval = { ...outgoing, status: "pending_approval" as const };
		expect(() => assertContactRequestAction(approval, "approve")).not.toThrow();
		const incoming = { ...outgoing, direction: "incoming" as const };
		expect(() => assertContactRequestAction(incoming, "accept")).not.toThrow();
		expect(() => assertContactRequestAction(incoming, "approve")).toThrow(WorkflowError);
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
		const calls: Array<{ agentId?: string; direction: string; page?: number; pageSize?: number }> = [];
		const humanRuntime = runtime("human", {
			listContactRequestPage: async (options: { agentId?: string; direction: string }) => {
				calls.push(options);
				return { ...emptyRequestPage(), data: [transitioned] };
			},
		});

		await expect(refreshContactRequestPerspective(humanRuntime, original)).resolves.toEqual(transitioned);
		expect(calls).toEqual([{ agentId: "agent-self", direction: "outgoing", page: 1, pageSize: 100 }]);
	});
});
