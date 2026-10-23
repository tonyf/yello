import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	transaction: vi.fn(),
	preferenceWrites: [] as { values: unknown; set: unknown }[],
	userId: "00000000-0000-4000-8000-000000000002",
}));

vi.mock("@server/db", () => ({
	db: {
		query: { connectionRequest: { findFirst: mocks.findFirst } },
		transaction: mocks.transaction,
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

vi.mock("@server/infra/rate-limit", () => ({
	rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

import * as schema from "@server/db/schema";
import app from "./connection-requests";

const sender = "00000000-0000-4000-8000-000000000001";

const requestId = "00000000-0000-4000-8000-0000000000aa";

const customPolicy = {
	version: 1,
	rules: { communication: { pii: { modes: { email: "allow" } } } },
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.preferenceWrites = [];
	mocks.transaction.mockImplementation(async (run: (tx: unknown) => unknown) =>
		run({
			execute: async () => undefined,
			update: () => ({
				set: () => ({ where: () => ({ returning: async () => [{ id: requestId, status: "accepted" }] }) }),
			}),
			insert: (table: unknown) => ({
				values: (values: unknown) => ({
					onConflictDoNothing: async () => undefined,
					onConflictDoUpdate: async ({ set }: { set: unknown }) => {
						if (table === schema.connectionPreference) mocks.preferenceWrites.push({ values, set });
					},
				}),
			}),
		}),
	);
});

describe("accepting a connection request", () => {
	it("resets both directions to live defaults when neither side sent a policy", async () => {
		mocks.findFirst.mockResolvedValue({
			id: requestId,
			fromUserId: sender,
			toUserId: mocks.userId,
			status: "pending",
			policy: null,
		});

		const response = await app.request(`/${requestId}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "accept" }),
		});

		expect(response.status).toBe(200);
		// A null policy replaces any custom policy left from an earlier connection between the same people.
		expect(mocks.preferenceWrites).toEqual([
			{ values: { userId: sender, peerUserId: mocks.userId, policy: null }, set: { policy: null } },
			{ values: { userId: mocks.userId, peerUserId: sender, policy: null }, set: { policy: null } },
		]);
	});

	it("stores each side's chosen policy", async () => {
		mocks.findFirst.mockResolvedValue({
			id: requestId,
			fromUserId: sender,
			toUserId: mocks.userId,
			status: "pending",
			policy: customPolicy,
		});

		const response = await app.request(`/${requestId}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "accept" }),
		});

		expect(response.status).toBe(200);
		expect(mocks.preferenceWrites[0]?.set).not.toEqual({ policy: null });
		expect(mocks.preferenceWrites[1]?.set).toEqual({ policy: null });
	});
});
