import { expect, it } from "vitest";
import type { Connection, ConnectionRequest } from "@/lib/api-types";
import { feedCards } from "./feed-model";
import { connectionCards } from "./friend-request";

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

it("retains declined and unsent history after a later direct connection", () => {
	const person = { id: "peer", name: "Peer", username: "peer", image: null };
	const connection = { connectionId: "connection", createdAt: "2026-09-15T00:00:00.000Z", peer: person } as Connection;
	const statuses = ["rejected", "send_denied", "accepted", "pending", "pending_send_approval"] as const;

	const requests = statuses.map((status) => ({
		id: status,
		direction: "incoming",
		fromUser: person,
		toUser: person,
		status,
		createdAt: "2024-01-01T00:00:00.000Z",
		reason: null,
	})) as ConnectionRequest[];

	const cards = connectionCards([connection], requests);
	expect(cards.map((card) => card.id)).toEqual(["person-peer", "rejected", "send_denied"]);
});
