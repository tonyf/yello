import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the source launcher reuses isolated state and resolves explicit overrides before launching", async () => {
	const root = mkdtempSync(join(tmpdir(), "yello-development-"));
	roots.push(root);
	const cli = join(root, "packages", "cli");

	for (const directory of [join(cli, "scripts"), join(cli, "src", "lib"), join(root, "bin")])
		mkdirSync(directory, { recursive: true });
	cpSync(join(import.meta.dir, "dev.ts"), join(cli, "scripts", "dev.ts"));
	cpSync(join(import.meta.dir, "../src/lib/paths.ts"), join(cli, "src", "lib", "paths.ts"));
	writeFileSync(join(root, "bin", "portless"), '#!/bin/sh\nprintf "%s" "http://api.yello.dev.localhost:1355"\n', {
		mode: 0o755,
	});
	writeFileSync(
		join(cli, "src", "index.ts"),
		`console.log(JSON.stringify({ root: process.env.YELLO_CONFIG_DIR, server: process.env.YELLO_SERVER_URL, certificate: process.env.NODE_EXTRA_CA_CERTS, args: process.argv.slice(2) }));`,
	);

	const run = async (overrides: NodeJS.ProcessEnv = {}) => {
		const child = Bun.spawn([process.execPath, "--no-env-file", join(cli, "scripts", "dev.ts"), "agent", "status"], {
			cwd: root,
			env: {
				...process.env,
				HOME: root,
				PATH: join(root, "bin"),
				YELLO_CONFIG_DIR: undefined,
				YELLO_SERVER_URL: undefined,
				NODE_EXTRA_CA_CERTS: "",
				PORTLESS_STATE_DIR: undefined,
				...overrides,
			},
			stdout: "pipe",
			stderr: "pipe",
		});

		const output = await new Response(child.stdout).text();
		expect(await child.exited, await new Response(child.stderr).text()).toBe(0);

		return JSON.parse(output);
	};

	const first = await run();
	expect(first).toEqual({
		root: resolve(realpathSync(root), ".data/cli"),
		server: "http://api.yello.dev.localhost:1355",
		certificate: "",
		args: ["agent", "status"],
	});
	expect(await run()).toEqual(first);
	expect(await run({ YELLO_CONFIG_DIR: " custom state ", YELLO_SERVER_URL: "http://127.0.0.1:4321" })).toMatchObject({
		root: resolve(realpathSync(root), "custom state"),
		server: "http://127.0.0.1:4321",
	});
});
