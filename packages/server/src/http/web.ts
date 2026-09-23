import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { MARKETING_SHELL_PATHS } from "./shell";
import type { AppEnv } from "./types";

export const WEB_DIST_ROOT = fileURLToPath(new URL("../../../web/dist/", import.meta.url));

export const MARKETING_DIST_ROOT = fileURLToPath(new URL("../../../marketing/dist/", import.meta.url));

// Paths owned by the marketing site are served its shell below. Everything
// else falls through to the app.

function cacheHeaders(path: string, c: { req: { path: string }; header: (name: string, value: string) => void }) {
	if (c.req.path.startsWith("/assets/")) {
		c.header("Cache-Control", "public, max-age=31536000, immutable");
	} else if (path.endsWith("index.html")) {
		c.header("Cache-Control", "no-cache");
	}
}

export function createWebRoutes(root = WEB_DIST_ROOT, marketingRoot = MARKETING_DIST_ROOT) {
	const marketingShell = serveStatic<AppEnv>({
		root: marketingRoot,
		path: "index.html",
		onFound: (_path, c) => c.header("Cache-Control", "no-cache"),
	});

	const appShell = serveStatic<AppEnv>({
		root,
		path: "index.html",
		onFound: (_path, c) => c.header("Cache-Control", "no-cache"),
	});

	const routes = new Hono<AppEnv>({ strict: false })
		// Static files from either bundle (hashed /assets/* names never collide).
		.use("*", serveStatic<AppEnv>({ root: marketingRoot, onFound: cacheHeaders }))
		.use("*", serveStatic<AppEnv>({ root, onFound: cacheHeaders }));

	for (const path of MARKETING_SHELL_PATHS) routes.get(path, marketingShell);

	return routes.get("*", appShell);
}

export const webRoutes = createWebRoutes();
