import { describe, expect, it, vi } from "vitest";

vi.mock("@server/db", () => ({ dbPool: vi.fn() }));
vi.mock("@server/features/auth", () => ({ auth: { api: {} } }));
vi.mock("@server/infra/s2", () => ({ checkChatStore: vi.fn() }));
vi.mock("@server/infra/logger", () => ({ logger: { error: vi.fn() }, serializeError: (error: unknown) => error }));

import { createSystemRoutes } from "./system";

describe("readiness", () => {
	it.each([
		[true, true, 200],
		[true, false, 503],
		[false, true, 503],
		[false, false, 503],
	])("checks both database=%s and chatStore=%s", async (database, chatStore, status) => {
		const check = (available: boolean) => (available ? Promise.resolve() : Promise.reject(new Error("offline")));
		const app = createSystemRoutes({
			checkDatabase: () => check(database),
			checkChatStore: () => check(chatStore),
			getAgentConfiguration: async () => ({}),
		});
		const response = await app.request("/api/ready");
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({
			ready: database && chatStore,
			checks: { database: database ? "ok" : "unreachable", chatStore: chatStore ? "ok" : "unreachable" },
		});
	});
});
