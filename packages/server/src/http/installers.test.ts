import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createInstallerRoutes } from "./installers";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("public installers", () => {
	it("serves the canonical scripts as uncached text", async () => {
		const root = await mkdtemp(join(tmpdir(), "yello-installers-"));
		directories.push(root);
		await writeFile(join(root, "install.sh"), "#!/bin/sh\necho yello\n");
		await writeFile(join(root, "install.ps1"), "Write-Output yello\n");
		await writeFile(join(root, "onboarding.md"), "# Set up Yello\n");
		const app = createInstallerRoutes(root);

		for (const [name, body] of [
			["install.sh", "#!/bin/sh\necho yello\n"],
			["install.ps1", "Write-Output yello\n"],
			["onboarding.md", "# Set up Yello\n"],
		]) {
			const response = await app.request(`/${name}`);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
			expect(response.headers.get("cache-control")).toBe("no-cache");
			expect(await response.text()).toBe(body);
		}
	});

	it.each(["install.sh", "onboarding.md"])("returns 404 instead of the SPA when %s is missing", async (name) => {
		const root = await mkdtemp(join(tmpdir(), "yello-installers-"));
		directories.push(root);
		await writeFile(join(root, "index.html"), "<html>App</html>");
		const app = createInstallerRoutes(root).get("*", (c) => c.html("<html>App</html>"));
		const response = await app.request(`/${name}`);
		expect(response.status).toBe(404);
		expect(await response.text()).not.toContain("<html>");
	});
});
