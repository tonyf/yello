import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	delete: vi.fn(),
	deleteWhere: vi.fn(),
	select: vi.fn(),
	selectWhere: vi.fn(),
	update: vi.fn(),
	updateSet: vi.fn(),
	updateWhere: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		delete: mocks.delete,
		select: mocks.select,
		update: mocks.update,
	},
}));

import { applyAgentProfileLifecycle, liveAgentProfileCondition } from "./agent-profile-lifecycle";

describe("agent profile lifecycle", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.deleteWhere.mockResolvedValue(undefined);
		mocks.updateWhere.mockResolvedValue(undefined);
		mocks.selectWhere.mockResolvedValue([]);
		mocks.delete.mockReturnValue({ where: mocks.deleteWhere });
		mocks.updateSet.mockReturnValue({ where: mocks.updateWhere });
		mocks.update.mockReturnValue({ set: mocks.updateSet });
		mocks.select.mockReturnValue({ from: () => ({ where: mocks.selectWhere }) });
	});

	it("keeps persistent profiles but requires ephemeral profiles to have a live runtime", () => {
		const now = new Date("2026-01-01T00:00:00.000Z");
		const query = new PgDialect().sqlToQuery(sql`${liveAgentProfileCondition(now)}`);

		expect(query.params).toEqual(["persistent", "ephemeral", "active", now.toISOString()]);
		expect(query.sql).toContain('"agent_profile"."agent_auth_id" is not null');
		expect(query.sql).toContain('"agent_auth"."expires_at" is null');
		expect(query.sql).toContain('"agent_auth"."expires_at" >');
	});

	function setCalls() {
		return mocks.updateSet.mock.calls.map(([values]) => values as Record<string, unknown>);
	}

	it("retires active swarm memberships, deletes unrelated ephemerals, and unbinds persistent profiles", async () => {
		await applyAgentProfileLifecycle({ type: "agent.revoked", agentId: crypto.randomUUID() });

		expect(mocks.deleteWhere).toHaveBeenCalledOnce();
		expect(setCalls()).toEqual([
			expect.objectContaining({ status: "removed", removedAt: expect.any(Date) }),
			expect.objectContaining({ agentAuthId: null }),
		]);
	});

	it("keeps the swarm exemption in the delete condition", async () => {
		await applyAgentProfileLifecycle({ type: "agent.revoked", agentId: crypto.randomUUID() });

		const condition = mocks.deleteWhere.mock.calls[0]?.[0];
		const query = new PgDialect().sqlToQuery(sql`${condition}`);
		expect(query.sql).toContain('not exists (select 1 from "swarm_member"');
	});

	it("deletes expired ephemeral profiles without unbinding reactivatable persistent profiles", async () => {
		await applyAgentProfileLifecycle({
			type: "agent.cleanup",
			metadata: { agentIds: [crypto.randomUUID()] },
		});

		expect(mocks.deleteWhere).toHaveBeenCalledOnce();
		expect(setCalls()).toEqual([expect.objectContaining({ status: "removed", removedAt: expect.any(Date) })]);
	});

	it("retires every profile bound to a revoked host", async () => {
		mocks.selectWhere.mockResolvedValue([{ id: crypto.randomUUID() }, { id: crypto.randomUUID() }]);

		await applyAgentProfileLifecycle({ type: "host.revoked", hostId: crypto.randomUUID() });

		expect(mocks.selectWhere).toHaveBeenCalledOnce();
		expect(mocks.deleteWhere).toHaveBeenCalledOnce();
		expect(setCalls()).toHaveLength(2);
	});

	it("does not retire the active runtime when its host is claimed", async () => {
		await applyAgentProfileLifecycle({ type: "host.claimed", hostId: crypto.randomUUID() });

		expect(mocks.selectWhere).not.toHaveBeenCalled();
		expect(mocks.deleteWhere).not.toHaveBeenCalled();
		expect(setCalls()).toEqual([]);
	});
});
