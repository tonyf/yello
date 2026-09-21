import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directories: string[] = [];

afterEach(async () => {
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function home() {
	const directory = await mkdtemp(join(tmpdir(), "yello-notification-cli-"));
	directories.push(directory);

	return directory;
}

async function run(directory: string, args: string[], env: NodeJS.ProcessEnv = {}) {
	const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "../index.ts"), ...args], {
		env: {
			...process.env,
			HOME: directory,
			USERPROFILE: directory,
			YELLO_CONFIG_DIR: join(directory, "other-store"),
			...env,
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	return { stdout, stderr, code };
}

test("status needs no login, never prompts, and does not create a notification store", async () => {
	const directory = await home();
	const result = await run(directory, ["notifications", "status", "--no-pretty"]);
	expect(result.code).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({
		command: "notifications.status",
		data: { enabled: false, ready: false },
	});
	expect(existsSync(join(directory, ".config/yello/notifications"))).toBe(false);
	expect(existsSync(join(directory, "other-store"))).toBe(false);
});

test("disable uses the user store regardless of per-session config overrides", async () => {
	const directory = await home();
	const result = await run(directory, ["notifications", "disable", "--no-pretty"]);
	expect(result.code).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({ command: "notifications.disable", data: { enabled: false } });
	expect(existsSync(join(directory, ".config/yello/notifications/settings.json"))).toBe(true);
	expect(existsSync(join(directory, "other-store"))).toBe(false);

	const sent = await run(directory, [
		"notifications",
		"send",
		"--title",
		"Yello",
		"--message",
		"secret-sentinel",
		"--no-pretty",
	]);

	expect(sent.code).toBe(1);
	expect(JSON.parse(sent.stderr).error.code).toBe("notifications_disabled");
	expect(sent.stdout + sent.stderr).not.toContain("secret-sentinel");
});

test("invalid arguments and unavailable sends never send telemetry or notification text", async () => {
	const directory = await home();
	let requests = 0;

	const server = Bun.serve({
		port: 0,
		fetch: () => {
			requests++;

			return new Response("{}");
		},
	});

	try {
		for (const args of [
			["notifications", "send", "--title", "Yello", "--message", "secret-sentinel", "--sound=false"],
			["notifications", "send", "--title", " ", "--message", "secret-sentinel"],
			["notifications", "status", "--as", "someone/agent"],
		]) {
			const result = await run(directory, [...args, "--no-pretty"], {
				YELLO_SENTRY_DSN: `http://public@127.0.0.1:${server.port}/1`,
			});

			expect(result.code).toBe(1);
			expect(JSON.parse(result.stderr).error.code).toBe("invalid_arguments");
			expect(result.stdout + result.stderr).not.toContain("secret-sentinel");
		}

		expect(requests).toBe(0);
	} finally {
		server.stop(true);
	}
});
