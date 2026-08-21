import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	API_BODY_LIMIT_BYTES,
	AVATAR_BODY_LIMIT_BYTES,
	apiBodyLimit,
	appErrorHandler,
	createApiTimeout,
	securityHeaders,
} from "../../src/http/middleware";
import type { AppEnv } from "../../src/http/types";

describe("HTTP middleware", () => {
	afterEach(() => vi.unstubAllEnvs());

	test("uses a same-origin browser CSP", async () => {
		vi.stubEnv("S2_BASIN", "browser-must-not-connect");
		const app = new Hono<AppEnv>({ strict: false }).use("*", securityHeaders).get("/", (c) => c.text("ok"));

		const web = await app.request("/");
		const webCsp = web.headers.get("Content-Security-Policy") ?? "";
		expect(webCsp).toContain("script-src 'self'");
		expect(webCsp).toContain("connect-src 'self'");
		expect(webCsp).not.toContain("cdn.jsdelivr.net");
		expect(webCsp).not.toContain("b.s2.dev");
	});

	test("returns timeout HTTP exceptions as 504 responses", async () => {
		const app = new Hono<AppEnv>().use("/api/*", createApiTimeout(5)).get("/api/slow", async (c) => {
			await new Promise((resolve) => setTimeout(resolve, 25));
			return c.json({ ok: true });
		});
		app.onError(appErrorHandler);

		const response = await app.request("/api/slow");
		expect(response.status).toBe(504);
		expect(await response.json()).toEqual({ error: "Request timed out" });
	});

	test("exempts the presence event stream from the API timeout", async () => {
		const app = new Hono<AppEnv>().use("/api/*", createApiTimeout(1)).get("/api/presence/events", async (c) => {
			await new Promise((resolve) => setTimeout(resolve, 10));
			return c.text("stream ready");
		});
		app.onError(appErrorHandler);

		const response = await app.request("/api/presence/events");
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("stream ready");
	});

	test("preserves other HTTP exception responses", async () => {
		const app = new Hono<AppEnv>().get("/teapot", () => {
			throw new HTTPException(418, { message: "Short and stout" });
		});
		app.onError(appErrorHandler);

		const response = await app.request("/teapot");
		expect(response.status).toBe(418);
		expect(await response.text()).toBe("Short and stout");
	});

	test("allows larger avatar uploads without raising the default API limit", async () => {
		const app = new Hono<AppEnv>()
			.use("/api/*", apiBodyLimit)
			.post("/api/data", async (c) => c.json({ size: (await c.req.arrayBuffer()).byteLength }))
			.put("/api/users/me/avatar", async (c) => c.json({ size: (await c.req.arrayBuffer()).byteLength }))
			.put("/api/agents/:id/avatar", async (c) => c.json({ size: (await c.req.arrayBuffer()).byteLength }));

		const overDefault = "x".repeat(API_BODY_LIMIT_BYTES + 1);
		expect((await app.request("/api/data", { method: "POST", body: overDefault })).status).toBe(413);
		expect((await app.request("/api/users/me/avatar", { method: "PUT", body: overDefault })).status).toBe(200);
		expect((await app.request("/api/agents/agent-1/avatar", { method: "PUT", body: overDefault })).status).toBe(200);

		const overAvatar = "x".repeat(AVATAR_BODY_LIMIT_BYTES + 1);
		expect((await app.request("/api/users/me/avatar", { method: "PUT", body: overAvatar })).status).toBe(413);
	});
});
