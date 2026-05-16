import "dotenv/config";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import api from "@/api/index";
import type { AuthType } from "@/lib/auth";
import { auth } from "@/lib/auth";

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
})
	.get("/api/health", (c) => c.json({ ok: true }))
	.get("/.well-known/agent-configuration", async (c) => {
		const api = auth.api as Record<string, (...args: unknown[]) => unknown>;
		const configuration = await api.getAgentConfiguration();
		return c.json(configuration as Record<string, unknown>);
	})
	.route("/api", api)
	.use("*", serveStatic({ root: "../web/dist" }))
	.get("*", serveStatic({ path: "../web/dist/index.html" }));

export default app;
export type AppType = typeof app;
