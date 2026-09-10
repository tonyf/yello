import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	getAgentSession: vi.fn(),
	findAgent: vi.fn(),
	findSwarm: vi.fn(),
	findMembership: vi.fn(),
	update: vi.fn(),
}));

function queryBuilder(rows: unknown[]) {
	return Object.assign(Promise.resolve(rows), {
		from() {
			return this;
		},
		where() {
			return this;
		},
		innerJoin() {
			return this;
		},
		leftJoin() {
			return this;
		},
		orderBy() {
			return this;
		},
		offset() {
			return this;
		},
		limit() {
			return this;
		},
		for() {
			return this;
		},
		set() {
			return this;
		},
		returning() {
			return this;
		},
	});
}

vi.mock("@server/db", () => {
	const db = {
		query: {
			agentProfile: { findFirst: mocks.findAgent },
			swarm: { findFirst: mocks.findSwarm },
			swarmMember: { findFirst: mocks.findMembership },
		},
		select: () => queryBuilder([]),
		update: mocks.update,
	};

	return { db: { ...db, transaction: (callback: (tx: typeof db) => unknown) => callback(db) } };
});

vi.mock("@server/features/auth/auth", () => ({
	auth: { api: { getSession: mocks.getSession, getAgentSession: mocks.getAgentSession } },
}));

import type { AuthType } from "@server/features/auth/middleware";
import { setupAuth } from "@server/features/auth/middleware";
import swarmRoutes from "./swarms";

const userId = "00000000-0000-4000-8000-000000000001";

const creatorId = "00000000-0000-4000-8000-000000000002";

const swarmId = "00000000-0000-4000-8000-000000000003";

const swarm = {
	id: swarmId,
	ownerUserId: userId,
	createdByAgentId: creatorId,
	status: "active",
	visibility: "public",
};

function scope(capability: "swarms:read" | "swarms:manage") {
	// Agent Auth filters session grants to the current request JWT's scope.
	mocks.getAgentSession.mockResolvedValue({
		userId,
		user: { id: userId },
		agent: { id: "runtime-id", capabilityGrants: [{ capability, status: "active" }] },
	});
}

function app() {
	return new Hono<{ Variables: AuthType }>().use("*", setupAuth).route("/swarms", swarmRoutes);
}

function update() {
	return app().request(`/swarms/${swarmId}`, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ visibility: "public" }),
	});
}

describe("swarm management projection", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.getSession.mockResolvedValue(null);
		mocks.findAgent.mockResolvedValue({ id: creatorId, organizationId: null });
		mocks.findSwarm.mockResolvedValue(swarm);
		mocks.findMembership.mockResolvedValue({ status: "active" });
		mocks.update.mockImplementation(() => queryBuilder([swarm]));
		scope("swarms:read");
	});

	it("reports creator access with a read JWT while requiring a manage JWT for mutations", async () => {
		const detail = await app().request(`/swarms/${swarmId}`);
		expect(detail.status).toBe(200);
		expect(await detail.json()).toMatchObject({ canManage: true });
		expect((await update()).status).toBe(403);
		expect(mocks.update).not.toHaveBeenCalled();

		scope("swarms:manage");
		expect((await update()).status).toBe(200);
		expect(mocks.update).toHaveBeenCalledOnce();
	});

	it.each(["left", "removed", null])("does not report creator access after membership becomes %s", async (status) => {
		mocks.findMembership.mockResolvedValue(status ? { status } : null);
		const detail = await app().request(`/swarms/${swarmId}`);
		expect(detail.status).toBe(200);
		expect(await detail.json()).toMatchObject({ canManage: false });
		scope("swarms:manage");
		expect((await update()).status).toBe(403);
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it("does not give an active sibling member creator access", async () => {
		mocks.findAgent.mockResolvedValue({ id: "sibling-id", organizationId: null });
		const detail = await app().request(`/swarms/${swarmId}`);
		expect(detail.status).toBe(200);
		expect(await detail.json()).toMatchObject({ canManage: false });
		scope("swarms:manage");
		expect((await update()).status).toBe(403);
	});

	it("reports the human owner's access without an agent session", async () => {
		mocks.getAgentSession.mockResolvedValue(null);
		mocks.getSession.mockResolvedValue({ user: { id: userId }, session: {} });
		const detail = await app().request(`/swarms/${swarmId}`);
		expect(detail.status).toBe(200);
		expect(await detail.json()).toMatchObject({ canManage: true });
		expect((await update()).status).toBe(200);
	});
});
