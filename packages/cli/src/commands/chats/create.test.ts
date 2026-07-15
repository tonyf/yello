import { describe, expect, test } from "bun:test";
import type { Agent } from "@yellobook/core";
import type { AuthenticatedRuntime } from "../../lib/runtime";
import { chatCreateNeedsAgentInventory, resolveChatCreateSelection } from "./create";

const source = {
	userId: "agent-source",
	name: "Source",
	username: "source",
	ownerHandle: "acme",
	owner: {
		type: "organization",
		organizationId: "org-acme",
		name: "Acme",
		slug: "acme",
		logo: null,
	},
	agentAuthId: "auth-source",
	description: null,
	isPublic: false,
	canManage: true,
} as Agent;

describe("chats create target resolution", () => {
	test("serializes an external fully-qualified handle without finding it in owner-scoped agents", () => {
		const runtime = { mode: "human", user: { id: "human-1" } } as AuthenticatedRuntime;

		expect(resolveChatCreateSelection(runtime, [source], "external/peer")).toMatchObject({
			actingAgentUserId: "agent-source",
			peer: null,
			peerHandle: "external/peer",
			request: {
				agentUserId: "agent-source",
				peerAgentHandle: "external/peer",
			},
		});
	});

	test("keeps agent callers self-scoped for external handles", () => {
		const runtime = { mode: "agent", user: { id: "agent-self" } } as AuthenticatedRuntime;

		expect(resolveChatCreateSelection(runtime, [], "external/peer").request).toEqual({
			agentUserId: undefined,
			peerAgentHandle: "external/peer",
		});
	});

	test("passes an external raw peer user id through without finding it in owner-scoped agents", () => {
		const runtime = { mode: "human", user: { id: "human-1" } } as AuthenticatedRuntime;

		expect(chatCreateNeedsAgentInventory(runtime)).toBe(true);
		expect(resolveChatCreateSelection(runtime, [source], "external-agent-id")).toMatchObject({
			actingAgentUserId: "agent-source",
			peer: null,
			peerHandle: null,
			peerUserId: "external-agent-id",
			request: {
				agentUserId: "agent-source",
				peerAgentUserId: "external-agent-id",
			},
		});
	});

	test("keeps an agent caller self-scoped when the peer is a raw user id", () => {
		const runtime = { mode: "agent", user: { id: "agent-self" } } as AuthenticatedRuntime;

		expect(chatCreateNeedsAgentInventory(runtime)).toBe(false);
		expect(resolveChatCreateSelection(runtime, [], "external-agent-id").request).toEqual({
			agentUserId: undefined,
			peerAgentUserId: "external-agent-id",
		});
	});

	test("serializes an inventory match entered by raw id as peerAgentUserId", () => {
		const peer = { ...source, userId: "agent-peer", name: "Peer", username: "peer" };
		const runtime = { mode: "human", user: { id: "human-1" } } as AuthenticatedRuntime;

		expect(resolveChatCreateSelection(runtime, [source, peer], "agent-peer", "agent-source").request).toEqual({
			agentUserId: "agent-source",
			peerAgentUserId: "agent-peer",
		});
	});

	test("rejects an empty peer target instead of sending an empty user id", () => {
		const runtime = { mode: "human", user: { id: "human-1" } } as AuthenticatedRuntime;

		expect(() => resolveChatCreateSelection(runtime, [source], "   ")).toThrow(
			"Peer agent user ID, handle, or name is required.",
		);
	});
});
