import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";

vi.mock("@server/db", () => ({ db: {}, dbPool: vi.fn(async () => []) }));
vi.mock("@server/http/web", () => ({
	webRoutes: new Hono().get("*", (c) => c.text("spa")),
}));

describe("top-level app routing", () => {
	test("returns JSON 404s for unknown API routes before the SPA fallback", async () => {
		process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_app_test";
		const { app } = await import("../../src/app");

		const missing = await app.request("/api/not-a-route");
		expect(missing.status).toBe(404);
		expect(missing.headers.get("Content-Type")).toContain("application/json");
		expect(await missing.json()).toEqual({ error: "Not found" });

		const removedHealth = await app.request("/api/health");
		expect(removedHealth.status).toBe(404);
		expect(await removedHealth.json()).toEqual({ error: "Not found" });

		const rootDocs = await app.request("/docs");
		expect(rootDocs.status).toBe(200);
		expect(await rootDocs.text()).toBe("spa");
	});

	test("serves Scalar only at the canonical API route with its CSP nonce", async () => {
		const { app } = await import("../../src/app");
		const response = await app.request("/api/docs");
		const csp = response.headers.get("Content-Security-Policy") ?? "";
		const html = await response.text();
		const nonce = csp.match(/'nonce-([^']+)'/)?.[1];

		expect(response.status).toBe(200);
		expect(csp).toContain("https://cdn.jsdelivr.net");
		expect(nonce).toBeTruthy();
		expect(html).toContain(`nonce="${nonce}"`);
		expect(html).toContain("/api/openapi");
	});
});
