import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("pi retains slow, canceled, and disconnected mutation receipts under Node", async () => {
	const child = Bun.spawn(["node", resolve(import.meta.dir, "fixtures/pi-connection-runtime.mjs")], {
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	expect(code, stderr).toBe(0);
	expect(stdout).toContain("Pi receipt runtime:");
}, 60000);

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

// Pi 0.85.1 keeps its five-second kill timer alive after an aborted exec exits.
test("Yello discovery uses native pi commands, autocomplete and picker components under Node", async () => {
	const child = Bun.spawn(["node", resolve(import.meta.dir, "fixtures/pi-discovery-runtime.mjs")], {
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	expect(code, stderr).toBe(0);
	expect(stdout).toContain("Pi discovery runtime:");
}, 15000);
