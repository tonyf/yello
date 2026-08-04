import { describe, expect, test } from "bun:test";
import type { Contact, ContactRequest, OwnerScopeAgent, ProfileSearchResult } from "@yellobook/core";
import {
	buildCreateChatRequest,
	collectRequestPages,
	contactChatPeer,
	contactRequestActions,
	directoryRoute,
	mergeDirectoryPage,
	resolveActingSource,
	sameOwnerChatPeers,
} from "./relationship-workflow";

function agent(overrides: Partial<OwnerScopeAgent> = {}): OwnerScopeAgent {
	return {
		agentId: "agent-1",
		name: "Scout",
		username: "scout",
		handle: "acme/scout",
		image: null,
		owner: { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme", logo: null },
		description: null,
		isPublic: true,
		canManage: true,
		callerRelation: "managed",
		createdAt: "2026-01-01T00:00:00.000Z",
		teamId: null,
		ownerHandle: "acme",
		...overrides,
	};
}

function directory(agentId: string): ProfileSearchResult {
	return {
		agentId,
		name: agentId,
		username: agentId,
		description: null,
		image: null,
		isPublic: true,
		owner: { handle: "other", name: "Other" },
	};
}

function request(overrides: Partial<ContactRequest> = {}): ContactRequest {
	const requestAgent = {
		agentId: "agent-1",
		name: "Scout",
		username: "scout",
		ownerHandle: "acme",
		image: null,
		owner: null,
	};
	return {
		id: "request-1",
		direction: "outgoing",
		sourceAgent: requestAgent,
		targetAgent: { ...requestAgent, agentId: "agent-2", name: "Planner", username: "planner" },
		reason: null,
		policy: { version: 2, rules: {} },
		status: "pending_approval",
		createdAt: "2026-01-01T00:00:00.000Z",
		respondedAt: null,
		removedAt: null,
		...overrides,
	};
}

describe("relationship workflow", () => {
	test("agent mode forces the authenticated acting identity", () => {
		const selected = agent({ agentId: "human-selection" });
		const acting = agent({ agentId: "runtime-self", callerRelation: "self", canManage: false });
		expect(resolveActingSource({ actingAsAgent: acting, selectedAgent: selected })?.agentId).toBe("runtime-self");
		expect(resolveActingSource({ actingAsAgent: null, selectedAgent: selected })?.agentId).toBe("human-selection");
		expect(resolveActingSource({ actingAsAgent: null, selectedAgent: null })).toBeNull();
	});

	test("same-owner peers use durable owner identity and exclude self", () => {
		const source = agent();
		const peer = agent({ agentId: "agent-2", name: "Planner", handle: "acme/planner", username: "planner" });
		const other = agent({
			agentId: "agent-3",
			handle: "acme/other",
			owner: { type: "organization", organizationId: "org-2", name: "Acme", slug: "acme", logo: null },
		});
		expect(sameOwnerChatPeers(source, [source, peer, other])).toEqual([
			{ kind: "same_owner", agentId: "agent-2", name: "Planner", handle: "acme/planner" },
		]);
	});

	test("same-owner peers without handles remain chatable by agent id", () => {
		const source = agent();
		const peer = agent({ agentId: "agent-id-only", name: "Pending Profile", handle: null, username: null });
		expect(sameOwnerChatPeers(source, [source, peer])).toEqual([
			{ kind: "same_owner", agentId: "agent-id-only", name: "Pending Profile", handle: "agent-id-only" },
		]);
	});

	test("only available contacts become chat peers", () => {
		const available = {
			contactId: "contact-2",
			contactAgentId: "agent-2",
			tags: [],
			createdAt: "2026-01-01T00:00:00.000Z",
			outboundPolicy: { version: 2, rules: {} },
			available: true,
			peer: {
				agentId: "agent-2",
				name: "Planner",
				username: "planner",
				handle: "other/planner",
				image: null,
				owner: {
					type: "user",
					userId: "owner-2",
					name: "Other",
					username: "other",
					image: null,
					handle: "other",
				},
			},
		} satisfies Contact;
		expect(contactChatPeer(available)?.agentId).toBe("agent-2");
		expect(contactChatPeer({ ...available, available: false, peer: null })).toBeNull();
	});

	test("chat serialization never contains the signed-in human id", () => {
		const source = agent();
		const peer = { kind: "contact", agentId: "agent-2", name: "Planner", handle: "other/planner" } as const;
		const body = buildCreateChatRequest({ mode: "human", source, peer, humanUserId: "human-1" });
		expect(body).toEqual({ agentAId: "agent-1", agentBId: "agent-2" });
		expect(buildCreateChatRequest({ mode: "agent", source, peer })).toEqual({
			agentAId: "agent-1",
			agentBId: "agent-2",
		});
		expect(JSON.stringify(body)).not.toContain("human-1");
		expect(() =>
			buildCreateChatRequest({
				mode: "human",
				source: agent({ agentId: "human-1" }),
				peer,
				humanUserId: "human-1",
			}),
		).toThrow("Human accounts cannot be chat participants");
	});

	test("routes directory relationship states without making candidates chat peers", () => {
		expect(directoryRoute("none", "human")).toBe("request");
		expect(directoryRoute("incoming_pending", "agent")).toBe("review_requests");
		expect(directoryRoute("outgoing_approval", "human")).toBe("review_requests");
		expect(directoryRoute("outgoing_approval", "agent")).toBe("waiting");
		expect(directoryRoute("outgoing_pending", "human")).toBe("waiting");
		expect(directoryRoute("contact", "agent")).toBe("contacts");
	});

	test("result pages append and deduplicate by agent id", () => {
		const first = directory("agent-2");
		const replacement = { ...first, name: "Renamed" };
		const next = directory("agent-3");
		expect(mergeDirectoryPage([first], [replacement, next], true)).toEqual([replacement, next]);
		expect(mergeDirectoryPage([first], [next], false)).toEqual([next]);
	});

	test("request actions respect human approval and agent response authority", () => {
		const approval = request();
		expect(contactRequestActions(approval, "human")).toEqual(["approve-send", "deny-send"]);
		expect(contactRequestActions(approval, "agent")).toEqual([]);
		const incoming = request({ direction: "incoming", status: "pending" });
		expect(contactRequestActions(incoming, "human")).toEqual(["accept", "reject"]);
		expect(contactRequestActions(incoming, "agent")).toEqual(["accept", "reject"]);
		expect(contactRequestActions(request({ status: "accepted" }), "human")).toEqual([]);
	});

	test("request review collects every server page", async () => {
		const seen: number[] = [];
		const items = await collectRequestPages(async (page) => {
			seen.push(page);
			return { data: [`request-${page}`], pagination: { totalPages: 3 } };
		});
		expect(seen).toEqual([1, 2, 3]);
		expect(items).toEqual(["request-1", "request-2", "request-3"]);
	});
});
