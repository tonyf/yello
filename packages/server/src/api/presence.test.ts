import type { Context } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	renew: vi.fn(),
	remove: vi.fn(),
}));

vi.mock("@server/db", () => ({ db: {} }));

vi.mock("@server/features/agents/visibility", () => ({ canViewResource: vi.fn() }));

vi.mock("@server/features/agents/visibility-context", () => ({ loadVisibilityContext: vi.fn() }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn() }, serializeError: vi.fn() }));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: Context, next: () => Promise<void>) => {
		c.set("agent", { id: "00000000-0000-4000-8000-000000000001" });
		await next();
	},
	requireAgent: async (_c: Context, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: Context, next: () => Promise<void>) => next(),
}));

vi.mock("@server/infra/rate-limit", () => ({
	rateLimit: () => async (_c: Context, next: () => Promise<void>) => next(),
}));

vi.mock("@server/features/presence/middleware", () => ({
	requirePresenceReadAccess: async (_c: Context, next: () => Promise<void>) => next(),
}));

vi.mock("@server/features/presence/presence", () => ({
	createPresenceSession: mocks.create,
	upsertPresenceSession: mocks.renew,
	deletePresenceSession: mocks.remove,
	queryPresenceSnapshots: vi.fn(),
}));

vi.mock("@server/features/presence/stream", () => ({ createPresenceEventStream: vi.fn() }));

import app from "./presence";

describe("presence write failure responses", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		const failure = new Error("Redis connection failed: internal infrastructure detail");
		mocks.create.mockRejectedValue(failure);
		mocks.renew.mockRejectedValue(failure);
		mocks.remove.mockRejectedValue(failure);
	});

	it.each([
		{ method: "POST", path: "/sessions", operation: "create" },
		{ method: "PUT", path: "/sessions/00000000-0000-4000-8000-000000000002", operation: "renew" },
		{ method: "DELETE", path: "/sessions/00000000-0000-4000-8000-000000000002", operation: "remove" },
	] as const)("keeps the public error contract for $method $path", async ({ method, path, operation }) => {
		const response = await app.request(path, {
			method,
			headers: { "content-type": "application/json" },
			body: method === "DELETE" ? undefined : JSON.stringify({ state: "active" }),
		});

		expect(mocks[operation]).toHaveBeenCalledOnce();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "Presence service unavailable" });
	});
});
