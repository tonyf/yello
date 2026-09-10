import { beforeEach, describe, expect, it, vi } from "vitest";

const viewerId = "00000000-0000-4000-8000-000000000001";

const sourceAgentId = "00000000-0000-4000-8000-000000000002";

const peerA = "00000000-0000-4000-8000-000000000003";

const peerB = "00000000-0000-4000-8000-000000000004";

const mocks = vi.hoisted(() => ({
	connectedIds: [] as string[],
	findSourceAgent: vi.fn(),
	loadVisibilityContext: vi.fn(),
	canViewResource: vi.fn(),
}));

function queryBuilder(result: unknown[]) {
	const builder = Promise.resolve(result) as Promise<unknown[]> & {
		from: ReturnType<typeof vi.fn>;
		where: ReturnType<typeof vi.fn>;
		innerJoin: ReturnType<typeof vi.fn>;
	};

	builder.from = vi.fn(() => builder);
	builder.where = vi.fn(() => builder);
	builder.innerJoin = vi.fn(() => builder);

	return builder;
}

vi.mock("@server/db", () => ({
	db: {
		query: { agentProfile: { findFirst: mocks.findSourceAgent } },
		select: vi.fn(() => queryBuilder(mocks.connectedIds.map((id) => ({ id })))),
	},
}));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: viewerId });
		c.set("agent", null);
		c.set("activeOrganizationId", null);
		await next();
	},
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/features/agents/visibility-context", () => ({
	loadVisibilityContext: mocks.loadVisibilityContext,
}));

vi.mock("@server/features/agents/visibility", () => ({ canViewResource: mocks.canViewResource }));

import app from "./connections";

describe("exact connection eligibility", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.connectedIds = [peerA, peerB];
		mocks.findSourceAgent.mockResolvedValue({
			id: sourceAgentId,
			userId: viewerId,
			organizationId: null,
			visibility: "private",
		});
		mocks.loadVisibilityContext.mockResolvedValue({});
		mocks.canViewResource.mockImplementation((_context, peerUserId) => peerUserId === peerB);
	});

	it("binds each result to the requested peer IDs and deduplicates them", async () => {
		const response = await app.request("/eligibility", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sourceAgentId, peerUserIds: [peerB, peerA, peerB] }),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			data: [
				{ peerUserId: peerB, canStartCrossOwnerChat: true },
				{ peerUserId: peerA, canStartCrossOwnerChat: false },
			],
		});
		expect(mocks.loadVisibilityContext).toHaveBeenCalledWith([viewerId, peerB, peerA]);
	});

	it("rejects the whole request when relationship churn makes a requested peer unauthorized", async () => {
		mocks.connectedIds = [peerA];

		const response = await app.request("/eligibility", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sourceAgentId, peerUserIds: [peerA, peerB] }),
		});

		expect(response.status).toBe(403);
		expect(mocks.loadVisibilityContext).not.toHaveBeenCalled();
	});

	it("validates bounded UUID input", async () => {
		const response = await app.request("/eligibility", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sourceAgentId, peerUserIds: ["not-a-uuid"] }),
		});

		expect(response.status).toBe(400);

		const oversizedResponse = await app.request("/eligibility", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				sourceAgentId,
				peerUserIds: Array.from(
					{ length: 101 },
					(_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
				),
			}),
		});

		expect(oversizedResponse.status).toBe(400);
	});
});
