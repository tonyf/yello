import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSiteRoutes } from "../src/http/site";
import { createWebRoutes } from "../src/http/web";

const root = mkdtempSync(join(tmpdir(), "yello-site-routes-"));

mkdirSync(join(root, "site-assets"));

mkdirSync(join(root, "social"));

writeFileSync(join(root, "index.html"), "public site");

writeFileSync(join(root, "site-assets", "main-abc.js"), "asset");

writeFileSync(join(root, "social", "home.png"), "image");

const routes = createSiteRoutes(root);

const webRoutes = createWebRoutes(root);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("public site routing", () => {
	it.each(["/", "/legal/terms", "/legal/privacy"])("serves %s from the site entry", async (path) => {
		const response = await routes.request(path);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("public site");
		expect(response.headers.get("cache-control")).toBe("no-cache");
	});

	it("keeps site assets apart from the app bundle", async () => {
		const asset = await routes.request("/site-assets/main-abc.js");
		expect(asset.status).toBe(200);
		expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect((await routes.request("/social/home.png")).status).toBe(200);
		expect((await routes.request("/site-assets/missing.js")).status).toBe(404);
		expect((await routes.request("/dashboard")).status).toBe(404);
		expect((await routes.request("/legal/accept")).status).toBe(404);
	});
});

describe("app routing", () => {
	it("keeps connect link pages out of search indexes", async () => {
		const response = await webRoutes.request("/c/some-token");
		expect(response.status).toBe(200);
		expect(response.headers.get("x-robots-tag")).toBe("noindex");
		expect((await webRoutes.request("/dashboard")).headers.get("x-robots-tag")).toBeNull();
	});
});
