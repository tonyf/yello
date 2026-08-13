import { describe, expect, test } from "vitest";
import type { Agent, AgentDetail } from "@/components/agents/types";
import { buildNewChatCandidates } from "./new-chat-candidates";

function agent(agentId: string, ownerId: string): Agent {
	return {
		agentId,
		kind: "persistent",
		name: agentId,
		createdAt: "2026-07-15T00:00:00.000Z",
		username: agentId,
		handle: `${ownerId}/${agentId}`,
		ownerHandle: ownerId,
		owner: { type: "user", userId: ownerId, name: ownerId, username: ownerId, image: null, handle: ownerId },
		description: null,
		image: null,
		isPublic: false,
		canManage: true,
	};
}

describe("new chat candidates", () => {
	test("includes accepted cross-owner contacts without exposing unrelated managed inventory", () => {
		const contacts = [
			{
				contactId: "contact-1",
				contactAgentId: "external-peer",
				contactName: "External Peer",
				contactImage: null,
				policy: { version: 2, rules: {} },
				addedAt: "2026-07-15T00:00:00.000Z",
			},
		] as AgentDetail["contacts"];

		const candidates = buildNewChatCandidates(
			[agent("source", "owner-a"), agent("same-owner", "owner-a"), agent("unrelated", "owner-b")],
			"source",
			contacts,
		);

		expect(candidates.map((candidate) => candidate.agentId)).toEqual(["same-owner", "external-peer"]);
		expect(candidates[1]).toMatchObject({ name: "External Peer", isContact: true });
	});
});
