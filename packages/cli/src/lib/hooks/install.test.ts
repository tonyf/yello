import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(hosts = ["codex", "claude", "pi", "hermes"], failure = "") {
	const root = mkdtempSync(join(tmpdir(), "yello-plugin-command-"));
	roots.push(root);
	const bin = join(root, "bin");
	const calls = join(root, "calls.jsonl");
	mkdirSync(bin);
	const config = join(root, "yello");
	mkdirSync(config);
	const credentials = join(config, "state.json");
	writeFileSync(credentials, "{}\n");

	for (const host of hosts)
		writeFileSync(
			join(bin, host),
			`#!${process.execPath}\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls)}, JSON.stringify({ host: ${JSON.stringify(host)}, args: process.argv.slice(2) }) + "\\n");\nif (${JSON.stringify(failure)} === ${JSON.stringify(host)}) { console.error("host refused removal"); process.exit(1); }\nconsole.log("{}");\n`,
			{ mode: 0o755 },
		);

	return {
		credentials,
		calls: () =>
			existsSync(calls)
				? readFileSync(calls, "utf8")
						.trim()
						.split("\n")
						.map((line) => z.object({ host: z.string(), args: z.array(z.string()) }).parse(JSON.parse(line)))
				: [],
		run: async (args: string[]) => {
			const child = Bun.spawn(
				[process.execPath, "--no-env-file", resolve(import.meta.dir, "../../index.ts"), "hooks", ...args],
				{
					cwd: root,
					env: { ...process.env, PATH: bin, YELLO_CONFIG_DIR: config, YELLO_SENTRY_DSN: "" },
					stdin: "ignore",
					stdout: "pipe",
					stderr: "pipe",
				},
			);

			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
				child.exited,
			]);

			return { stdout, stderr, exitCode };
		},
	};
}

const Success = z.object({
	command: z.string(),
	data: z.object({
		results: z.array(
			z.object({
				via: z.string(),
				configuration: z.string(),
				error: z.object({ code: z.string(), message: z.string() }).optional(),
			}),
		),
	}),
});

const removal = {
	hermes: ["plugins", "remove", "yello"],
	pi: ["remove", "git:github.com/tonyf/yello-skill"],
	codex: ["plugin", "remove", "yello@yello", "--json"],
	claude: ["plugin", "uninstall", "yello@yello", "--scope", "user", "--keep-data", "--yes", "--json"],
};

test.each(["codex", "claude", "pi", "hermes", "all"] as const)(
	"hooks uninstall removes only the selected host plugins: %s",
	async (via) => {
		const f = fixture();
		const result = await f.run(["uninstall", "--via", via]);
		expect(result.exitCode, result.stderr).toBe(0);
		const hosts = via === "all" ? (["codex", "claude", "pi", "hermes"] as const) : [via];
		expect(Success.parse(JSON.parse(result.stdout))).toMatchObject({
			command: "hooks.uninstall",
			data: { results: hosts.map((host) => ({ via: host, configuration: "uninstalled" })) },
		});
		expect(f.calls()).toEqual(hosts.map((host) => ({ host, args: removal[host] })));
		expect(readFileSync(f.credentials, "utf8")).toBe("{}\n");
	},
);

test("hooks uninstall all attempts every host and reports a partial failure", async () => {
	const f = fixture(undefined, "codex");
	const result = await f.run(["uninstall", "--via", "all"]);
	expect(result.exitCode).toBe(1);
	expect(Success.parse(JSON.parse(result.stdout)).data.results).toMatchObject([
		{
			via: "codex",
			configuration: "failed",
			error: { code: "plugin_uninstall_failed", message: expect.stringContaining("host refused removal") },
		},
		{ via: "claude", configuration: "uninstalled" },
		{ via: "pi", configuration: "uninstalled" },
		{ via: "hermes", configuration: "uninstalled" },
	]);
	expect(f.calls().map(({ host }) => host)).toEqual(["codex", "claude", "pi", "hermes"]);
});

test("hooks uninstall reports a missing host CLI without claiming removal", async () => {
	const f = fixture([]);
	const result = await f.run(["uninstall", "--via", "codex"]);
	expect(result.exitCode).toBe(1);
	expect(Success.parse(JSON.parse(result.stdout)).data.results).toMatchObject([
		{ via: "codex", configuration: "failed", error: { code: "host_cli_missing" } },
	]);
	expect(f.calls()).toEqual([]);
});

test("hooks uninstall rejects an unknown host before invoking host commands", async () => {
	const f = fixture();
	const result = await f.run(["uninstall", "--via", "other"]);
	expect(result.exitCode).toBe(1);
	expect(f.calls()).toEqual([]);
});

test("hooks install retains marketplace registration and host-specific installation", async () => {
	const f = fixture();
	const result = await f.run(["install", "--via", "all", "--marketplace", "/local/marketplace"]);
	expect(result.exitCode, result.stderr).toBe(0);
	expect(f.calls()).toEqual([
		{ host: "codex", args: ["plugin", "marketplace", "add", "/local/marketplace", "--json"] },
		{ host: "codex", args: ["plugin", "add", "yello@yello", "--json"] },
		{ host: "claude", args: ["plugin", "marketplace", "add", "/local/marketplace"] },
		{ host: "claude", args: ["plugin", "install", "yello@yello", "--scope", "user", "--yes", "--json"] },
		{ host: "pi", args: ["install", "/local/marketplace"] },
		{ host: "hermes", args: ["plugins", "install", "/local/marketplace", "--force", "--enable"] },
	]);
});

test.each([
	["tonyf/yello-skill", "git:github.com/tonyf/yello-skill"],
	["/local/dev package", "/local/dev package"],
	["git:github.com/example/yello-fork", "git:github.com/example/yello-fork"],
])("pi installation and removal target the same package source: %s", async (marketplace, source) => {
	const f = fixture(["pi"]);
	const installed = await f.run(["install", "--via", "pi", "--marketplace", marketplace]);
	expect(installed.exitCode, installed.stderr).toBe(0);
	const removed = await f.run(["uninstall", "--via", "pi", "--marketplace", marketplace]);
	expect(removed.exitCode, removed.stderr).toBe(0);
	expect(JSON.parse(removed.stdout)).toMatchObject({
		command: "hooks.uninstall",
		data: { results: [{ via: "pi", plugin: source, configuration: "uninstalled" }] },
	});
	expect(f.calls()).toEqual([
		{ host: "pi", args: ["install", source] },
		{ host: "pi", args: ["remove", source] },
	]);
	expect(readFileSync(f.credentials, "utf8")).toBe("{}\n");
});

test("hooks install reports top-level failure while preserving successful hosts", async () => {
	const f = fixture(undefined, "codex");
	const result = await f.run(["install", "--via", "all"]);
	expect(result.exitCode).toBe(1);
	expect(result.stdout).toBe("");
	expect(JSON.parse(result.stderr)).toMatchObject({
		ok: false,
		error: { code: "plugin_install_failed" },
		data: {
			results: [
				{ via: "codex", configuration: "failed" },
				{ via: "claude", configuration: "installed" },
				{ via: "pi", configuration: "installed" },
				{ via: "hermes", configuration: "installed" },
			],
		},
	});
	expect(f.calls().map(({ host }) => host)).toEqual(["codex", "claude", "claude", "pi", "hermes"]);
});
