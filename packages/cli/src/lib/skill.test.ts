import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledSkillMarkdown, SKILL_NAME, SKILL_SOURCE_URL, skillInstallInstructions } from "@/lib/skill";
import { signMacOSExecutable } from "../../scripts/sign-executable";

const PLUGIN_DIR = join(import.meta.dir, "..", "..", "skill");

const REFERENCE_DIR = join(PLUGIN_DIR, "skills", "yello-agent", "references");

function allSkillMarkdown() {
	return [
		bundledSkillMarkdown(),
		...readdirSync(REFERENCE_DIR).map((file) => readFileSync(join(REFERENCE_DIR, file), "utf8")),
	].join("\n");
}

describe("agent skill", () => {
	test("bundled skill exists with valid frontmatter", () => {
		const markdown = bundledSkillMarkdown();
		expect(markdown.startsWith("---\n")).toBe(true);
		expect(markdown).toContain(`name: ${SKILL_NAME}`);
		expect(markdown).toContain("description:");
		// Native tools remain an explicit trial while routine guidance uses the CLI.
		expect(markdown).toContain("references/mcp.md");
		expect(markdown).toContain("allowed-tools: Bash(yello:*)");
		expect(markdown).not.toContain("--json");
	});

	test("skill references only commands that exist", () => {
		const markdown = allSkillMarkdown();

		// Every `yello <group>` mentioned in the skill must be a real command group.
		// Agent commands can carry a global identity selector before their group.
		const groups = new Set(
			[...markdown.matchAll(/yello (?:--as \S+ )?([a-z][a-z-]*)/g)]
				.map((match) => match[1])
				.filter((group): group is string => !!group && group !== "login" && group !== "whoami"),
		);

		const known = new Set([
			"agent",
			"delivery",
			"chats",
			"connections",
			"logout",
			"profile",
			"privacy",
			"skill",
			"swarm",
			"update",
		]);

		for (const group of groups) {
			expect(known.has(group), `unknown command group in SKILL.md: yello ${group}`).toBe(true);
		}
	});

	test("people-connection examples target people rather than agent handles", () => {
		const markdown = allSkillMarkdown();
		const targets = [...markdown.matchAll(/yello connections request ([^\s`]+)/g)].map((match) => match[1]);
		expect(targets.length).toBeGreaterThan(0);

		for (const target of targets) {
			expect(target).toMatch(/^@?[a-z0-9-]+$/);
			expect(target).not.toContain("/");
		}
	});

	test("both host manifests declare the same plugin version and hook files", () => {
		const claude = JSON.parse(readFileSync(join(PLUGIN_DIR, ".claude-plugin", "plugin.json"), "utf8"));
		const codex = JSON.parse(readFileSync(join(PLUGIN_DIR, ".codex-plugin", "plugin.json"), "utf8"));
		expect(claude.name).toBe("yello");
		expect(codex.name).toBe("yello");
		expect(claude.version).toBe(codex.version);
		expect(claude.channels).toEqual([{ server: "yello" }]);
		expect(claude.mcpServers.yello.args).toEqual(["hooks", "channel"]);

		for (const manifest of [claude, codex]) {
			const hooks = JSON.parse(readFileSync(join(PLUGIN_DIR, manifest.hooks), "utf8"));
			const [handler] = hooks.hooks.SessionStart[0].hooks;
			expect([handler.command, ...(handler.args ?? [])].join(" ")).toContain("hooks session-start --via");
			expect(handler.statusMessage).toBe("Yello session startup");
		}

		// Only Claude Code has the Monitor tool, so only its prompt hook keeps the stream armed.
		const claudeHooks = JSON.parse(readFileSync(join(PLUGIN_DIR, claude.hooks), "utf8"));
		const [check] = claudeHooks.hooks.UserPromptSubmit[0].hooks;
		expect([check.command, ...check.args].join(" ")).toContain("hooks prompt-check --via claude");
		expect(check.timeout).toBeLessThanOrEqual(5);
		const codexHooks = JSON.stringify(JSON.parse(readFileSync(join(PLUGIN_DIR, codex.hooks), "utf8")));
		expect(codexHooks).not.toContain("prompt-check");
	});

	test("installation instructions support common package runners", () => {
		const instructions = skillInstallInstructions();
		expect(instructions).toContain(`npx skills add ${SKILL_SOURCE_URL}`);
		expect(instructions).toContain(`bunx skills add ${SKILL_SOURCE_URL}`);
		expect(instructions).toContain(`pnpm dlx skills add ${SKILL_SOURCE_URL}`);
		expect(instructions).toContain(`yarn dlx skills add ${SKILL_SOURCE_URL}`);
	});

	test("standalone binary shows the embedded skill and prints installation instructions", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-skill-standalone-"));
		const binary = join(root, process.platform === "win32" ? "yello.exe" : "yello");

		try {
			const build = Bun.spawnSync([
				"bun",
				"build",
				"--compile",
				"--minify",
				join(import.meta.dir, "..", "index.ts"),
				"--outfile",
				binary,
			]);

			expect(build.exitCode, build.stderr.toString()).toBe(0);

			if (process.platform === "darwin") signMacOSExecutable(binary);

			const show = Bun.spawnSync([binary, "skill", "show"], { cwd: root });
			expect(show.exitCode, show.stderr.toString()).toBe(0);
			expect(show.stdout.toString()).toBe(bundledSkillMarkdown());

			// Every routed reference must remain readable without the installed skill directory.
			const links = [...show.stdout.toString().matchAll(/\]\(references\/([a-z-]+)\.md\)/g)];
			expect(links.map((match) => `${match[1]}.md`).sort()).toEqual(readdirSync(REFERENCE_DIR).sort());

			for (const [, name] of links) {
				const reference = Bun.spawnSync([binary, "skill", "show", "--reference", name!], { cwd: root });
				expect(reference.exitCode, reference.stderr.toString()).toBe(0);
				expect(reference.stdout.toString()).toBe(readFileSync(join(REFERENCE_DIR, `${name}.md`), "utf8"));
			}

			const missing = Bun.spawnSync([binary, "skill", "show", "--reference", "../SKILL"], {
				cwd: root,
				env: { ...process.env, AI_AGENT: "test" },
			});

			expect(missing.exitCode).not.toBe(0);
			expect(missing.stdout.toString()).toBe("");
			expect(JSON.parse(missing.stderr.toString()).error.code).toBe("invalid_arguments");

			const install = Bun.spawnSync([binary, "skill", "install"], {
				cwd: root,
				env: { ...process.env, AI_AGENT: "test" },
			});

			expect(install.exitCode, install.stderr.toString()).toBe(0);
			expect(install.stdout.toString()).toBe(skillInstallInstructions());
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 30_000);

	// Codex loads plugin hooks only from the legacy .codex-plugin manifest, so there is no portable
	// root plugin.json; both host manifests still follow the Agent Plugins name rule.
	test("host manifests use an Agent Plugins compliant name", () => {
		for (const host of [".claude-plugin", ".codex-plugin"]) {
			const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, host, "plugin.json"), "utf-8")) as { name?: string };
			// 1-64 chars of lowercase alphanumerics, hyphens, and periods; alphanumeric
			// at both ends; no double hyphens or periods.
			expect(manifest.name).toMatch(/^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/);
			expect(manifest.name).not.toMatch(/--|\.\./);
		}
	});

	test("skill frontmatter uses only Agent Skills spec fields", () => {
		const frontmatter = bundledSkillMarkdown().split("---\n")[1] ?? "";
		const keys = [...frontmatter.matchAll(/^([a-z-]+):/gm)].map((match) => match[1]);
		const specFields = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);

		for (const key of keys) {
			expect(specFields.has(key ?? ""), `non-spec frontmatter field: ${key}`).toBe(true);
		}
	});
});
