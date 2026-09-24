import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import type { AppEnv } from "./types";

export const SITE_DIST_ROOT = fileURLToPath(new URL("../../../site/dist/", import.meta.url));

export function createSiteRoutes(root = SITE_DIST_ROOT) {
	const staticFiles = serveStatic<AppEnv>({
		root,
		onFound: (path, c) => {
			c.header("Cache-Control", path.includes("/site-assets/") ? "public, max-age=31536000, immutable" : "no-cache");
		},
	});

	const entry = serveStatic<AppEnv>({
		root,
		path: "index.html",
		onFound: (_path, c) => c.header("Cache-Control", "no-cache"),
	});

	return new Hono<AppEnv>({ strict: false })
		.get("/site-assets/*", staticFiles)
		.all("/site-assets/*", (c) => c.notFound())
		.get("/social/*", staticFiles)
		.all("/social/*", (c) => c.notFound())
		.get("/", entry)
		.all("/", (c) => c.notFound())
		.get("/legal/terms", entry)
		.get("/legal/privacy", entry)
		.all("/legal/terms", (c) => c.notFound())
		.all("/legal/privacy", (c) => c.notFound());
}

export const siteRoutes = createSiteRoutes();
