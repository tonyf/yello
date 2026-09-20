import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("packaged Hermes plugin isolates queued input, lifecycle and inherited contexts", async () => {
	const child = Bun.spawn(["python3", resolve(import.meta.dir, "../../../tests/hermes_plugin_test.py")], {
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	expect(code, stdout + stderr).toBe(0);
	expect(stderr).toContain("OK");
});

test.skipIf(!process.env.YELLO_HERMES_SOURCE)("Yello loads in the actual Hermes plugin runtime", async () => {
	const child = Bun.spawn(
		[process.env.YELLO_HERMES_PYTHON ?? "python3", resolve(import.meta.dir, "../../../tests/hermes_runtime_test.py")],
		{ stdout: "pipe", stderr: "pipe" },
	);

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	expect(code, stdout + stderr).toBe(0);
	expect(stderr).toContain("OK");
});
