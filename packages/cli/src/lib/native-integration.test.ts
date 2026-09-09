import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MAX_NATIVE_SYMLINK_HOPS } from "./delivery/constants";
import { lifecycleFixture } from "./delivery/fixtures/lifecycle";
import { cliInvocation, shellQuote } from "./delivery/setup";
import { hooksStatus } from "./delivery/status";
import { installHooks, NativeConfiguration } from "./native-integration";

for (const harness of ["codex", "claude"] as const) {
	test(`${harness} installation is idempotent and preserves every unowned key and handler`, () => {
		const f = lifecycleFixture();
		const path = join(f.configDir, "settings.json");
		writeFileSync(
			path,
			JSON.stringify({
				custom: { theme: "dark" },
				hooks: {
					Stop: [
						{
							matcher: "custom",
							metadata: 4,
							hooks: [
								{ type: "command", command: "echo owned-by-user", timeout: 5, custom: "keep" },
								{ type: "command", command: `old command # yello-native:${harness}` },
							],
						},
					],
				},
			}),
		);
		const result = installHooks(harness, path);
		const once = readFileSync(path, "utf8");
		expect(installHooks(harness, path)).toEqual(result);
		expect(readFileSync(path, "utf8")).toBe(once);
		const config = JSON.parse(once);
		expect(config.custom).toEqual({ theme: "dark" });
		expect(config.hooks.Stop[0]).toEqual({
			matcher: "custom",
			metadata: 4,
			hooks: [{ type: "command", command: "echo owned-by-user", timeout: 5, custom: "keep" }],
		});
		const events =
			harness === "codex"
				? ["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "Stop"]
				: ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"];
		expect(result.events).toEqual(events);
		const command = `YELLO_CONFIG_DIR=${shellQuote(resolve(f.configDir))} exec ${[...cliInvocation(), "hook", "run", "--harness", harness].map(shellQuote).join(" ")} # yello-native:${harness}`;
		for (const event of events)
			expect(config.hooks[event].at(-1)).toEqual({ hooks: [{ type: "command", command, timeout: 10 }] });
		expect(Object.keys(config).sort()).toEqual(["custom", "hooks"]);
		expect(hooksStatus(harness).installed).toBe(true);
		expect(JSON.parse(readFileSync(join(f.configDir, "delivery/hooks.json"), "utf8"))[harness]).toEqual({
			configPath: path,
		});
		delete config.hooks[events[0] ?? "SessionStart"];
		writeFileSync(path, JSON.stringify(config));
		expect(hooksStatus(harness).installed).toBe(false);
	});
}

test("install follows a dangling final symlink without replacing it", () => {
	const f = lifecycleFixture();
	const link = join(f.configDir, "settings.json");
	const target = join(f.configDir, "target.json");
	symlinkSync("target.json", link);
	installHooks("claude", link);
	expect(lstatSync(link).isSymbolicLink()).toBe(true);
	expect(readlinkSync(link)).toBe("target.json");
	expect(JSON.parse(readFileSync(target, "utf8")).hooks.Stop).toHaveLength(1);
	expect(lstatSync(target).mode & 0o777).toBe(0o600);
});

test("install preserves an existing target through a symlink chain", () => {
	const f = lifecycleFixture();
	const target = join(f.configDir, "target.json");
	writeFileSync(target, '{"custom":7}');
	symlinkSync("target.json", join(f.configDir, "middle"));
	symlinkSync("middle", join(f.configDir, "link"));
	installHooks("codex", join(f.configDir, "link"));
	expect(JSON.parse(readFileSync(target, "utf8")).custom).toBe(7);
	expect(readlinkSync(join(f.configDir, "link"))).toBe("middle");
});

test("install rejects symlink loops and chains beyond 40 hops", () => {
	const f = lifecycleFixture();
	symlinkSync("b", join(f.configDir, "a"));
	symlinkSync("a", join(f.configDir, "b"));
	expect(() => installHooks("codex", join(f.configDir, "a"))).toThrow(
		expect.objectContaining({ code: "native_config_invalid" }),
	);
	for (let i = 0; i <= MAX_NATIVE_SYMLINK_HOPS; i++) symlinkSync(`chain-${i + 1}`, join(f.configDir, `chain-${i}`));
	expect(() => installHooks("codex", join(f.configDir, "chain-0"))).toThrow(
		expect.objectContaining({ code: "native_config_invalid" }),
	);
});

for (const text of ["{", "[]", "null", '{"hooks":[]}', '{"hooks":{"Stop":{}}}', '{"hooks":{"Stop":[{}]}}']) {
	test(`install rejects malformed native configuration ${text}`, () => {
		const f = lifecycleFixture();
		const path = join(f.configDir, "settings.json");
		writeFileSync(path, text);
		expect(() => installHooks("claude", path)).toThrow(expect.objectContaining({ code: "native_config_invalid" }));
		expect(readFileSync(path, "utf8")).toBe(text);
	});
}

test("concurrent-edit digest abort preserves the other writer and removes wx temporary files", () => {
	const f = lifecycleFixture();
	const path = join(f.configDir, "settings.json");
	writeFileSync(path, "{}");
	const file = new NativeConfiguration(path);
	writeFileSync(path, '{"otherWriter":true}');
	expect(() => file.commit({ replaced: true })).toThrow(expect.objectContaining({ code: "native_config_changed" }));
	expect(readFileSync(path, "utf8")).toBe('{"otherWriter":true}');
	expect(readdirSync(f.configDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("installing the default path replaces an earlier location override", () => {
	const f = lifecycleFixture();
	installHooks("codex", join(f.configDir, "custom.json"));
	const installed = installHooks("codex");
	expect(installed.configPath).toBe(join(f.configDir, "codex/hooks.json"));
	expect(JSON.parse(readFileSync(join(f.configDir, "delivery/hooks.json"), "utf8")).codex.configPath).toBe(
		installed.configPath,
	);
	expect(hooksStatus("codex").installed).toBe(true);
});

for (const inTarget of [false, true]) {
	test(`install follows directory symlinks before .. in ${inTarget ? "link target" : "requested path"}`, () => {
		const f = lifecycleFixture();
		mkdirSync(join(f.configDir, "actual/deep"), { recursive: true });
		symlinkSync("actual/deep", join(f.configDir, "alias"));
		const requested = `${f.configDir}/alias/../settings.json`;
		if (inTarget) symlinkSync("alias/../settings.json", join(f.configDir, "link"));
		writeFileSync(join(f.configDir, "settings.json"), '{"untouched":true}');
		const result = installHooks("claude", inTarget ? join(f.configDir, "link") : requested);
		expect(result.configPath).toBe(inTarget ? join(f.configDir, "link") : requested);
		expect(JSON.parse(readFileSync(result.configPath, "utf8")).hooks.Stop).toHaveLength(1);
		expect(readFileSync(join(f.configDir, "settings.json"), "utf8")).toBe('{"untouched":true}');
		expect(hooksStatus("claude").installed).toBe(true);
	});
}

test("Windows ordinary CLI startup succeeds and hook installation returns native_platform_unsupported", async () => {
	const f = lifecycleFixture();
	const preload = join(f.configDir, "win32.ts");
	// Load the host process-identity FFI before simulating Windows for the command tree.
	writeFileSync(
		preload,
		`await import(${JSON.stringify(join(import.meta.dir, "delivery/process-identity.ts"))}); Object.defineProperty(process, "platform", { value: "win32" });`,
	);
	const entry = join(import.meta.dir, "../index.ts");
	for (const args of [["--help"], ["hook", "install", "--harness", "codex"]]) {
		const child = Bun.spawn([process.execPath, "--preload", preload, entry, ...args], {
			env: { ...process.env, YELLO_CONFIG_DIR: f.configDir },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		if (args[0] === "--help") {
			expect(code).toBe(0);
			expect(stdout).toContain("Usage");
		} else {
			expect(code).not.toBe(0);
			expect(stdout + stderr).toContain("native_platform_unsupported");
		}
		expect(stdout + stderr).not.toContain("libc.so.6");
	}
});
