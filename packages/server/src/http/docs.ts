import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { getDocsResponseHeaders, rewriteDocsRequestPath } from "./docs-static";
import type { AppEnv } from "./types";

export const DOCS_DIST_ROOT = fileURLToPath(new URL("../../../docs/build/client/", import.meta.url));

function setDocsHeaders(path: string, c: { header(name: string, value: string): void }) {
	for (const [name, value] of Object.entries(getDocsResponseHeaders(path))) {
		c.header(name, value);
	}
}

export function createDocsRoutes(root = DOCS_DIST_ROOT) {
	const staticFiles = serveStatic<AppEnv>({
		root,
		rewriteRequestPath: rewriteDocsRequestPath,
		mimes: {
			data: "text/x-script",
			md: "text/markdown; charset=utf-8",
		},
		onFound: setDocsHeaders,
	});

	return new Hono<AppEnv>({ strict: false })
		.get("/assets/*", staticFiles)
		.get("/api/search", staticFiles)
		.get("/api/search.data", staticFiles)
		.get("/docs", staticFiles)
		.get("/docs.data", staticFiles)
		.get("/docs/*", staticFiles)
		.get("/llms.txt", staticFiles)
		.get("/llms-full.txt", staticFiles)
		.get("/llms.mdx/*", staticFiles)
		.all("/api/search", (c) => c.notFound())
		.all("/api/search.data", (c) => c.notFound())
		.all("/docs", (c) => c.notFound())
		.all("/docs.data", (c) => c.notFound())
		.all("/docs/*", (c) => c.notFound())
		.all("/llms.txt", (c) => c.notFound())
		.all("/llms-full.txt", (c) => c.notFound())
		.all("/llms.mdx/*", (c) => c.notFound());
}

export const docsRoutes = createDocsRoutes();
