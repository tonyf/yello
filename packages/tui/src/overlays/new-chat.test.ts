import { describe, expect, test } from "bun:test";
import type { Agent, AgentContact } from "@yellobook/core";
import { buildNewChatCandidates } from "./new-chat";

function agent(userId: string, ownerId: string): Agent {
	return {
		userId,
		handle: userId,
		name: userId,
		username: userId,
		handle: `${ownerId}/${userId}`,
		ownerHandle: ownerId,
		owner: { type: "organization", organizationId: ownerId, name: ownerId, slug: ownerId, logo: null },
		agentAuthId: `auth-${userId}`,
		description: null,
		isPublic: false,
	};
}

describe("TUI new chat candidates", () => {
	test("includes accepted cross-owner contacts and excludes unrelated owner inventory", () => {
		const source = agent("source", "owner-a");
		const contacts = [
			{
				contactId: "contact-1",
				contactUserId: "external-peer",
				contactName: "External Peer",
				contactImage: null,
				policy: { version: 2, rules: {} },
				addedAt: "2026-07-15T00:00:00.000Z",
			},
		] as AgentContact[];

		const candidates = buildNewChatCandidates(
			[source, agent("same-owner", "owner-a"), agent("unrelated", "owner-b")],
			source,
			contacts,
		);

		expect(candidates.map((candidate) => candidate.userId)).toEqual(["same-owner", "external-peer"]);
		expect(candidates[1]).toMatchObject({ name: "External Peer", isContact: true });
	});
});
