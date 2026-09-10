import { Hono } from "hono";
import { expect, it } from "vitest";
import { securityHeaders } from "./middleware";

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
