import { readFile } from "node:fs/promises";
import { Hono } from "hono";

// Available on API-only development hosts too, without a frontend build.
const svg = new URL("../../public/favicon.svg", import.meta.url);

const ico = new URL("../../public/favicon.ico", import.meta.url);

export const brandRoutes = new Hono()
	.get("/favicon.svg", async (c) => {
		c.header("Cache-Control", "public, max-age=3600");

		return c.body(await readFile(svg, "utf8"), 200, { "Content-Type": "image/svg+xml" });
	})
	.get("/favicon.ico", async (c) => {
		c.header("Cache-Control", "public, max-age=3600");

		return c.body(new Uint8Array(await readFile(ico)), 200, { "Content-Type": "image/x-icon" });
	});
