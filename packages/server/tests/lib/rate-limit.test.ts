import { rateLimit, resetRateLimitMemory } from "@server/lib/platform/rate-limit";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeApp(options?: { limit?: number; windowSeconds?: number; user?: { id: string } | null }) {
	const app = new Hono();
	app.use("*", async (c, next) => {
		if (options?.user) c.set("user" as never, options.user as never);
		await next();
	});
	app.post(
		"/thing",
		rateLimit({ name: "test-limit", limit: options?.limit ?? 3, windowSeconds: options?.windowSeconds ?? 60 }),
		(c) => c.json({ ok: true }),
	);
	return app;
}

beforeEach(() => {
	process.env.RATE_LIMIT_FORCE = "1";
	resetRateLimitMemory();
});

afterEach(() => {
	delete process.env.RATE_LIMIT_FORCE;
	delete process.env.RATE_LIMIT_TEST_LIMIT;
});

describe("rateLimit", () => {
	it("allows requests under the limit and rejects beyond it with Retry-After", async () => {
		const app = makeApp({ limit: 2, user: { id: "user-1" } });

		expect((await app.request("/thing", { method: "POST" })).status).toBe(200);
		expect((await app.request("/thing", { method: "POST" })).status).toBe(200);

		const limited = await app.request("/thing", { method: "POST" });
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect(await limited.json()).toEqual({ error: "Rate limit exceeded. Retry later." });
	});

	it("tracks principals independently (user id, then IP fallback)", async () => {
		const appUserA = makeApp({ limit: 1, user: { id: "user-a" } });
		expect((await appUserA.request("/thing", { method: "POST" })).status).toBe(200);
		expect((await appUserA.request("/thing", { method: "POST" })).status).toBe(429);

		// Different user, same limiter name and window: separate bucket.
		const appUserB = makeApp({ limit: 1, user: { id: "user-b" } });
		expect((await appUserB.request("/thing", { method: "POST" })).status).toBe(200);

		// Anonymous requests fall back to x-forwarded-for.
		const anonApp = makeApp({ limit: 1, user: null });
		const asIp = (ip: string) => anonApp.request("/thing", { method: "POST", headers: { "x-forwarded-for": ip } });
		expect((await asIp("10.0.0.1")).status).toBe(200);
		expect((await asIp("10.0.0.1")).status).toBe(429);
		expect((await asIp("10.0.0.2")).status).toBe(200);
	});

	it("supports env overrides, including 0 to disable", async () => {
		process.env.RATE_LIMIT_TEST_LIMIT = "0";
		const app = makeApp({ limit: 1, user: { id: "user-1" } });
		for (let i = 0; i < 5; i++) {
			expect((await app.request("/thing", { method: "POST" })).status).toBe(200);
		}
	});

	it("is a no-op under NODE_ENV=test without RATE_LIMIT_FORCE", async () => {
		delete process.env.RATE_LIMIT_FORCE;
		const app = makeApp({ limit: 1, user: { id: "user-1" } });
		for (let i = 0; i < 5; i++) {
			expect((await app.request("/thing", { method: "POST" })).status).toBe(200);
		}
	});
});
