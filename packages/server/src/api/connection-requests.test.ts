import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	agent: null as { id: string; name: string } | null,
	findMany: vi.fn(),
	findFirstConnection: vi.fn(),
	findFirstRequest: vi.fn(),
	update: vi.fn(),
	sendConnectionRequestEmail: vi.fn(),
	insert: vi.fn(),
	select: vi.fn(),
	selectRows: [] as unknown[],
	userId: "00000000-0000-4000-8000-000000000001",
}));

vi.mock("@server/db", () => {
	const db = {
		query: {
			connectionRequest: { findMany: mocks.findMany, findFirst: mocks.findFirstRequest },
			connection: { findFirst: mocks.findFirstConnection },
		},
		insert: mocks.insert,
		select: mocks.select,
		update: mocks.update,
		execute: async () => undefined,
		transaction: async (run: (tx: unknown) => unknown) => run(db),
	};

	return { db };
});

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId });
		c.set("agent", mocks.agent);
		await next();
	},
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/infra/rate-limit", () => ({
	rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/infra/email", () => ({
	sendConnectionRequestEmail: mocks.sendConnectionRequestEmail,
}));

vi.mock("@server/infra/portless", () => ({ getWebUrl: () => "https://yello.test" }));

import app from "./connection-requests";

describe("connection request targets", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.agent = null;
		mocks.userId = "00000000-0000-4000-8000-000000000001";
		mocks.findMany.mockResolvedValue([]);
		mocks.selectRows = [];
		mocks.select.mockImplementation(() => ({
			from: () => ({
				where: () => ({
					limit: async () => mocks.selectRows,
				}),
			}),
		}));
	});

	it("does not return the signed-in user as a prospective connection", async () => {
		mocks.selectRows = [
			{
				userId: mocks.userId,
				username: "me",
				name: "Me",
				image: null,
			},
		];

		const response = await app.request("/lookup/me");

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "User not found" });
	});

	it("returns another user by exact username", async () => {
		const target = {
			userId: "00000000-0000-4000-8000-000000000002",
			username: "alice",
			name: "Alice",
			image: null,
			bio: "I build dependable tools.",
		};

		mocks.selectRows = [target];

		const response = await app.request("/lookup/alice");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ profile: target });
	});

	it("still rejects a direct request to yourself", async () => {
		mocks.selectRows = [{ id: mocks.userId }];

		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "me" }),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "You cannot connect with yourself" });
		expect(mocks.insert).not.toHaveBeenCalled();
	});

	it("filters the hub request query to active statuses", async () => {
		const response = await app.request("/?direction=outgoing&scope=active");

		expect(response.status).toBe(200);
		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					fromUserId: { eq: mocks.userId },
					status: { in: ["pending_send_approval", "pending"] },
				}),
			}),
		);
	});

	it("preserves exact filtering for the legacy status query", async () => {
		const response = await app.request("/?direction=incoming&status=rejected");

		expect(response.status).toBe(200);
		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					toUserId: { eq: mocks.userId },
					status: { eq: "rejected" },
				},
			}),
		);
	});

	it("gives an explicit legacy status precedence over the UI scope", async () => {
		const response = await app.request("/?direction=outgoing&scope=active&status=accepted");

		expect(response.status).toBe(200);
		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					fromUserId: { eq: mocks.userId },
					status: { eq: "accepted" },
				},
			}),
		);
	});
});

const senderId = "00000000-0000-4000-8000-000000000001";

const recipientId = "00000000-0000-4000-8000-000000000002";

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
		mocks.findMany.mockResolvedValue([request]);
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

describe("connection request emails", () => {
	const requestId = "00000000-0000-4000-8000-0000000000aa";
	const sender = { name: "Tony", username: "tony", email: "tony@example.test" };

	const recipient = {
		id: "00000000-0000-4000-8000-000000000002",
		name: "Mira",
		username: "mira",
		email: "mira@example.test",
	};

	const today = new Date().toISOString().slice(0, 10);
	const pairKey = (kind: string) => `connection-request/${mocks.userId}/${recipient.id}/${kind}/${today}`;

	beforeEach(() => {
		vi.resetAllMocks();
		mocks.agent = null;
		mocks.userId = "00000000-0000-4000-8000-000000000001";
		mocks.findFirstConnection.mockResolvedValue(undefined);
		mocks.sendConnectionRequestEmail.mockResolvedValue(undefined);

		/*
		 * The first select resolves the recipient; the email lookup then resolves the sender.
		 */
		mocks.select
			.mockImplementationOnce(() => ({ from: () => ({ where: () => ({ limit: async () => [recipient] }) }) }))
			.mockImplementationOnce(() => ({ from: () => ({ where: () => ({ limit: async () => [sender] }) }) }));

		mocks.insert.mockImplementation(() => ({
			values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ id: requestId }] }) }),
		}));
	});

	it("emails the recipient when a person sends a request", async () => {
		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "mira" }),
		});

		expect(response.status).toBe(201);

		await vi.waitFor(() =>
			expect(mocks.sendConnectionRequestEmail).toHaveBeenCalledWith(
				"mira@example.test",
				{
					sourcePersonName: "Tony",
					targetPersonName: "Mira",
					proposingAgentName: null,
					dashboardUrl: "https://yello.test/dashboard/connections?modal=requests&tab=incoming",
					kind: "incoming",
				},
				{ idempotencyKey: pairKey("incoming") },
			),
		);
	});

	it("names a sender who has no display name by handle", async () => {
		mocks.select.mockReset();
		mocks.select
			.mockImplementationOnce(() => ({ from: () => ({ where: () => ({ limit: async () => [recipient] }) }) }))
			.mockImplementationOnce(() => ({
				from: () => ({ where: () => ({ limit: async () => [{ ...sender, name: "" }] }) }),
			}));

		await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "mira" }),
		});

		await vi.waitFor(() =>
			expect(mocks.sendConnectionRequestEmail).toHaveBeenCalledWith(
				"mira@example.test",
				expect.objectContaining({ sourcePersonName: "@tony" }),
				expect.anything(),
			),
		);
	});

	it("emails the sender for approval when their agent proposes a request", async () => {
		mocks.agent = { id: "00000000-0000-4000-8000-0000000000bb", name: "trip-planner" };

		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "mira", reason: "Plan the trip" }),
		});

		expect(response.status).toBe(201);

		await vi.waitFor(() =>
			expect(mocks.sendConnectionRequestEmail).toHaveBeenCalledWith(
				"tony@example.test",
				expect.objectContaining({ proposingAgentName: "trip-planner", kind: "send-approval" }),
				{ idempotencyKey: pairKey("send-approval") },
			),
		);
	});

	it("emails the recipient once the sender approves their agent's request", async () => {
		mocks.select.mockReset();
		mocks.select.mockImplementation(() => ({
			from: () => ({
				where: async () => [{ id: mocks.userId, ...sender }, recipient],
			}),
		}));
		mocks.findFirstRequest.mockResolvedValue({
			id: requestId,
			fromUserId: mocks.userId,
			toUserId: recipient.id,
			status: "pending_send_approval",
		});
		mocks.update.mockImplementation(() => ({
			set: () => ({ where: () => ({ returning: async () => [{ id: requestId, status: "pending" }] }) }),
		}));

		const response = await app.request(`/${requestId}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "approve_send" }),
		});

		expect(response.status).toBe(200);

		await vi.waitFor(() =>
			expect(mocks.sendConnectionRequestEmail).toHaveBeenCalledWith(
				"mira@example.test",
				expect.objectContaining({ sourcePersonName: "Tony", kind: "incoming" }),
				{ idempotencyKey: pairKey("incoming") },
			),
		);
	});

	it("still creates the request when the email fails", async () => {
		mocks.sendConnectionRequestEmail.mockRejectedValue(new Error("Resend is down"));

		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "mira" }),
		});

		expect(response.status).toBe(201);
		await vi.waitFor(() => expect(mocks.sendConnectionRequestEmail).toHaveBeenCalled());
	});
});
