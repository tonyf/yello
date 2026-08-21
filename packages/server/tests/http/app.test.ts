import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const sentryMiddleware = vi.hoisted(() =>
	vi.fn(async (_context: unknown, next: () => Promise<void>) => {
		await next();
	}),
);
const sentry = vi.hoisted(() => vi.fn(() => sentryMiddleware));

vi.mock("@server/db", () => ({ db: {}, dbPool: vi.fn(async () => []) }));
vi.mock("@server/http/web", () => ({
	webRoutes: new Hono().get("*", (c) => c.text("spa")),
}));
vi.mock("@sentry/hono/bun", () => ({ sentry }));

describe("top-level app routing", () => {
	beforeAll(() => {
		vi.stubEnv("SENTRY_DSN", "https://public@example.invalid/1");
		vi.stubEnv("NODE_ENV", "test");
	});

	afterAll(() => vi.unstubAllEnvs());

	test("returns JSON 404s for unknown API routes before the SPA fallback", async () => {
		process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_app_test";
		const { app } = await import("../../src/app");
		expect(sentry).toHaveBeenCalledWith(app, {
			dsn: "https://public@example.invalid/1",
			environment: "test",
			tracesSampleRate: 0,
		});

		const missing = await app.request("/api/not-a-route");
		expect(missing.status).toBe(404);
		expect(missing.headers.get("Content-Type")).toContain("application/json");
		expect(await missing.json()).toEqual({ error: "Not found" });

		const removedHealth = await app.request("/api/health");
		expect(removedHealth.status).toBe(404);
		expect(await removedHealth.json()).toEqual({ error: "Not found" });

		const oldDocs = await app.request("/api/docs");
		expect(oldDocs.status).toBe(404);
		expect(await oldDocs.json()).toEqual({ error: "Not found" });
	});
});
