import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import type { AppEnv } from "./types";

export const WEB_DIST_ROOT = fileURLToPath(new URL("../../../web/dist/", import.meta.url));

export function createWebRoutes(root = WEB_DIST_ROOT) {
	return new Hono<AppEnv>({ strict: false })
		.use(
			"*",
			serveStatic<AppEnv>({
				root,
				onFound: (path, c) => {
					if (c.req.path.startsWith("/assets/")) {
						c.header("Cache-Control", "public, max-age=31536000, immutable");
					} else if (path.endsWith("index.html")) {
						c.header("Cache-Control", "no-cache");
					}
				},
			}),
		)
		.get(
			"*",
			serveStatic<AppEnv>({
				root,
				path: "index.html",
				onFound: (_path, c) => {
					c.header("Cache-Control", "no-cache");

					// Connect links name their owner and connect whoever opens them; crawlers that skip
					// JavaScript never see the page's own robots meta.
					if (c.req.path.startsWith("/c/")) c.header("X-Robots-Tag", "noindex");
				},
			}),
		);
}

export const webRoutes = createWebRoutes();
