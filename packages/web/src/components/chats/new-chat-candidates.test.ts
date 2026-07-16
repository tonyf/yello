import { describe, expect, test } from "vitest";
import type { Agent, AgentDetail } from "@/components/agents/types";
import { buildNewChatCandidates } from "./new-chat-candidates";

function agent(userId: string, ownerId: string): Agent {
	return {
		userId,
		handle: userId,
		name: userId,
		createdAt: "2026-07-15T00:00:00.000Z",
		username: userId,
		handle: `${ownerId}/${userId}`,
		ownerHandle: ownerId,
		owner: { type: "organization", organizationId: ownerId, name: ownerId, slug: ownerId, logo: null },
		agentAuthId: `auth-${userId}`,
		description: null,
		isPublic: false,
	};
}

describe("new chat candidates", () => {
	test("includes accepted cross-owner contacts without exposing unrelated managed inventory", () => {
		const contacts = [
			{
				contactId: "contact-1",
				contactUserId: "external-peer",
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

		expect(candidates.map((candidate) => candidate.userId)).toEqual(["same-owner", "external-peer"]);
		expect(candidates[1]).toMatchObject({ name: "External Peer", isContact: true });
	});
});
