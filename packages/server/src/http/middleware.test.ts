import { Hono } from "hono";
import { expect, it } from "vitest";
import { createApiTimeout, securityHeaders } from "./middleware";
import type { AppEnv } from "./types";

it("allows the browser to send Sentry events without allowing arbitrary connections", async () => {
	const app = new Hono();
	app.use("*", securityHeaders);
	app.get("/", (c) => c.html("<html><body>Yello</body></html>"));

	const response = await app.request("/");
	const connectSources = response.headers
		.get("content-security-policy")
		?.split(";")
		.map((directive) => directive.trim())
		.find((directive) => directive.startsWith("connect-src "));

	expect(connectSources).toBe("connect-src 'self' https://o4512043556339712.ingest.us.sentry.io");
});

it.each([
	"/api/events/stream",
	"/api/events/stream/",
	"/api/events/v2/stream",
	"/api/events/v2/stream/",
])("exempts SSE alias %s from ordinary request timeouts", async (path) => {
	const app = new Hono<AppEnv>().use("*", createApiTimeout(1)).get(path, async (c) => {
		await new Promise((resolve) => setTimeout(resolve, 5));
		return c.text("stream");
	});
	expect((await app.request(path)).status).toBe(200);
});
