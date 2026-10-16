import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	delete: vi.fn(),
	deleteWhere: vi.fn(),
	select: vi.fn(),
	selectWhere: vi.fn(),
	update: vi.fn(),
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
		mocks.update.mockReturnValue({ set: () => ({ where: mocks.updateWhere }) });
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

	it("deletes an ephemeral profile and unbinds a persistent profile when a runtime is revoked", async () => {
		await applyAgentProfileLifecycle({ type: "agent.revoked", agentId: crypto.randomUUID() });

		expect(mocks.deleteWhere).toHaveBeenCalledTimes(2);
		expect(mocks.updateWhere).toHaveBeenCalledOnce();
	});

	it("deletes expired ephemeral profiles without unbinding reactivatable persistent profiles", async () => {
		await applyAgentProfileLifecycle({
			type: "agent.cleanup",
			metadata: { agentIds: [crypto.randomUUID()] },
		});

		expect(mocks.deleteWhere).toHaveBeenCalledTimes(2);
		expect(mocks.updateWhere).not.toHaveBeenCalled();
	});

	it("retires every profile bound to a revoked host", async () => {
		mocks.selectWhere.mockResolvedValue([{ id: crypto.randomUUID() }, { id: crypto.randomUUID() }]);

		await applyAgentProfileLifecycle({ type: "host.revoked", hostId: crypto.randomUUID() });

		expect(mocks.selectWhere).toHaveBeenCalledOnce();
		expect(mocks.deleteWhere).toHaveBeenCalledTimes(2);
		expect(mocks.updateWhere).toHaveBeenCalledOnce();
	});
});
