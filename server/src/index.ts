import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import "dotenv/config";
import api from "@/api/index";
import type { AuthType } from "@/lib/auth";

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
})
	.route("/api", api)
	.use("*", serveStatic({ root: "../web/dist" }))
	.get("*", serveStatic({ path: "../web/dist/index.html" }));

export default app;
export type AppType = typeof app;
