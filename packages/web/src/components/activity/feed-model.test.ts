import { expect, it } from "vitest";
import { extendFeedOrder } from "./feed-model";
import { feedCards } from "./feed-model";
import { connectionCards } from "./friend-request";

it("inserts interleaving history by timestamp while retaining published timestamps and withholding new activity", () => {
	const published = [
		{ id: "recent", at: "2026-09-15" },
		{ id: "old-request", at: "2024-01-01" },
	];

	const result = extendFeedOrder(published, [
		{ id: "new-arrival", at: "2026-09-16" },
		{ id: "old-request", at: "2026-09-16" },
		published[0],
		{ id: "older-page", at: "2026-07-15" },
		{ id: "oldest", at: "2023-01-01" },
	]);

	expect(result).toEqual([
		published[0],
		{ id: "older-page", at: "2026-07-15" },
		published[1],
		{ id: "oldest", at: "2023-01-01" },
	]);
	expect(extendFeedOrder(result, result)).toBe(result);
});

it.each(["rejected", "send_denied", "pending"] as const)(
	"orders %s request cards by their latest status transition",
	(status) => {
		const at = "2026-09-15T00:00:00.000Z";
		const person = { id: "peer", name: "Peer", username: "peer", image: null };

		const friends = connectionCards(
			[],
			[
				{
					id: "request",
					direction: "incoming",
					fromUser: person,
					toUser: person,
					fromUserId: person.id,
					toUserId: person.id,
					proposedByAgentId: null,
					proposedByAgent: null,
					reason: null,
					status,
					createdAt: "2024-01-01T00:00:00.000Z",
					acceptedAt: null,
					rejectedAt: status === "rejected" ? at : null,
					sendDeniedAt: status === "send_denied" ? at : null,
					sendApprovedAt: status === "pending" ? at : "2024-01-01T00:00:00.000Z",
				},
			],
		);

		expect(friends[0].createdAt).toBe("2024-01-01T00:00:00.000Z");
		expect(friends[0].occurredAt).toBe(at);
		expect(feedCards([], [], friends)[0].at).toBe(at);
	},
);
