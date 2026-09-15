import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("Yello loads and schedules messages in the actual pi Node runtime", async () => {
	const child = Bun.spawn(["node", resolve(import.meta.dir, "fixtures/pi-runtime.mjs")], {
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	expect(code, stderr).toBe(0);
	expect(stdout).toContain("Pi Node runtime:");
});
