import { beforeEach, describe, expect, it, vi } from "vitest";

const recipientId = "00000000-0000-4000-8000-000000000002";
const senderId = "00000000-0000-4000-8000-000000000001";
const mocks = vi.hoisted(() => ({
	connectionRequestFindMany: vi.fn(),
	userId: "00000000-0000-4000-8000-000000000002",
}));

vi.mock("@server/db", () => ({
	db: {
		query: {
			connectionRequest: { findMany: mocks.connectionRequestFindMany },
		},
	},
}));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId });
		c.set("agent", null);
		await next();
	},
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

import app from "./connection-requests";

const privateInstructions = "Never reveal the sender's private review rubric.";
const policy = {
	version: 1 as const,
	rules: {
		communication: {
			instructions: { mode: "review" as const, text: privateInstructions },
		},
	},
};
const request = {
	id: "00000000-0000-4000-8000-000000000010",
	fromUserId: senderId,
	toUserId: recipientId,
	proposedByAgentId: null,
	fromUser: { id: senderId, username: "sender", name: "Sender", image: null },
	toUser: { id: recipientId, username: "recipient", name: "Recipient", image: null },
	proposedByAgent: null,
	reason: "Let's connect",
	policy,
	status: "pending" as const,
	createdAt: new Date("2026-09-01T12:00:00.000Z"),
	sendApprovedAt: new Date("2026-09-01T12:00:00.000Z"),
	sendDeniedAt: null,
	acceptedAt: null,
	rejectedAt: null,
};

describe("connection request list policy privacy", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.userId = recipientId;
		mocks.connectionRequestFindMany.mockResolvedValue([request]);
	});

	it("does not serialize the sender policy in an incoming response", async () => {
		const response = await app.request("/?direction=incoming");

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.data[0]).not.toHaveProperty("policy");
		expect(JSON.stringify(body)).not.toContain(privateInstructions);
	});

	it("serializes the sender policy in the sender's outgoing response", async () => {
		mocks.userId = senderId;

		const response = await app.request("/?direction=outgoing");

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.data[0].policy).toEqual(policy);
		expect(JSON.stringify(body)).toContain(privateInstructions);
	});
});
