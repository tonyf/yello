import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebRoutes } from "../src/http/web";

let testRoot: string | undefined;

afterEach(async () => {
	if (testRoot) await rm(testRoot, { recursive: true, force: true });
	testRoot = undefined;
});

describe("static web routes", () => {
	test("uses immutable asset caching and no-cache HTML fallbacks", async () => {
		testRoot = await mkdtemp(join(tmpdir(), "yello-web-"));
		await mkdir(join(testRoot, "assets"));
		await writeFile(join(testRoot, "assets", "app.abc123.js"), "console.log('ok')");
		await writeFile(join(testRoot, "index.html"), "<main>Yello</main>");
		const app = createWebRoutes(testRoot);

		const asset = await app.request("/assets/app.abc123.js");
		expect(asset.status).toBe(200);
		expect(asset.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

		const index = await app.request("/");
		expect(index.status).toBe(200);
		expect(index.headers.get("Cache-Control")).toBe("no-cache");
		expect(await index.text()).toBe("<main>Yello</main>");

		const clientRoute = await app.request("/dashboard/chats");
		expect(clientRoute.status).toBe(200);
		expect(clientRoute.headers.get("Cache-Control")).toBe("no-cache");
		expect(await clientRoute.text()).toBe("<main>Yello</main>");
	});
});
