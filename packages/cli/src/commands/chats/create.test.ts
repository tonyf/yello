import { describe, expect, test } from "bun:test";
import type { Agent } from "@yellobook/core";
import type { AuthenticatedRuntime } from "../../lib/runtime";
import { resolveChatCreateSelection } from "./create";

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
});
