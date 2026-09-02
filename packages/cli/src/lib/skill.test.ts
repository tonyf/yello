import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledSkillMarkdown, SKILL_NAME, SKILL_SOURCE_URL, skillInstallInstructions } from "@/lib/skill";

const PLUGIN_DIR = join(import.meta.dir, "..", "..", "skill");

describe("agent skill", () => {
	test("bundled skill exists with valid frontmatter", () => {
		const markdown = bundledSkillMarkdown();
		expect(markdown.startsWith("---\n")).toBe(true);
		expect(markdown).toContain(`name: ${SKILL_NAME}`);
		expect(markdown).toContain("description:");
		// Agent detection selecting JSON is the core integration contract.
		expect(markdown).toContain("Detected AI agents receive compact JSON by default");
		expect(markdown).not.toContain("--json");
	});

	test("skill references only commands that exist", () => {
		const markdown = bundledSkillMarkdown();
		// Every `yello <group>` mentioned in the skill must be a real command group.
		// The leading [a-z] keeps flags out of the match.
		const groups = new Set(
			[...markdown.matchAll(/yello ([a-z][a-z-]*)/g)]
				.map((match) => match[1])
				.filter((group): group is string => !!group && group !== "login" && group !== "whoami"),
		);
		const known = new Set(["agent", "chats", "connections", "logout", "profile", "skill", "update"]);
		for (const group of groups) {
			expect(known.has(group), `unknown command group in SKILL.md: yello ${group}`).toBe(true);
		}
	});

	test("people-connection examples target people rather than agent handles", () => {
		const markdown = bundledSkillMarkdown();
		const targets = [...markdown.matchAll(/yello connections request\s+(\S+)/g)].map((match) => match[1]);
		expect(targets.length).toBeGreaterThan(0);
		for (const target of targets) {
			expect(target?.startsWith("@")).toBe(true);
			expect(target).not.toContain("/");
		}
	});

	test("installation instructions support common package runners", () => {
		const instructions = skillInstallInstructions();
		expect(instructions).toContain(`npx skills add ${SKILL_SOURCE_URL}`);
		expect(instructions).toContain(`bunx skills add ${SKILL_SOURCE_URL}`);
		expect(instructions).toContain(`pnpm dlx skills add ${SKILL_SOURCE_URL}`);
		expect(instructions).toContain(`yarn dlx skills add ${SKILL_SOURCE_URL}`);
	});

	test("installation instructions use a runtime skill source override", () => {
		const sourceUrl = "https://skills.example.test/yello-agent";
		expect(skillInstallInstructions(sourceUrl)).toContain(`npx skills add ${sourceUrl}`);
	});

	test("standalone binary shows the embedded skill and prints installation instructions", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-skill-standalone-"));
		const binary = join(root, process.platform === "win32" ? "yello.exe" : "yello");
		const builtSourceUrl = "https://built.example.test/yello-agent";
		const sourceUrl = "https://skills.example.test/yello-agent";
		try {
			const build = Bun.spawnSync([
				"bun",
				"build",
				"--compile",
				"--minify",
				"--define",
				`YELLO_BUILT_SKILL_SOURCE_URL=${JSON.stringify(builtSourceUrl)}`,
				join(import.meta.dir, "..", "index.ts"),
				"--outfile",
				binary,
			]);
			expect(build.exitCode, build.stderr.toString()).toBe(0);

			const show = Bun.spawnSync([binary, "skill", "show"], { cwd: root });
			expect(show.exitCode, show.stderr.toString()).toBe(0);
			expect(show.stdout.toString()).toBe(bundledSkillMarkdown());

			const install = Bun.spawnSync([binary, "skill", "install"], {
				cwd: root,
				env: { ...process.env, AI_AGENT: "test", YELLO_SKILL_SOURCE_URL: sourceUrl },
			});
			expect(install.exitCode, install.stderr.toString()).toBe(0);
			expect(install.stdout.toString()).toBe(skillInstallInstructions(sourceUrl));

			const builtDefault = Bun.spawnSync([binary, "skill", "install"], {
				cwd: root,
				env: { ...process.env, AI_AGENT: "test", YELLO_SKILL_SOURCE_URL: "" },
			});
			expect(builtDefault.exitCode, builtDefault.stderr.toString()).toBe(0);
			expect(builtDefault.stdout.toString()).toBe(skillInstallInstructions(builtSourceUrl));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 30_000);

	test("plugin manifest conforms to the Agent Plugins standard", () => {
		const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "plugin.json"), "utf-8")) as {
			$schema?: string;
			name?: string;
		};
		expect(manifest.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
		// 1-64 chars of lowercase alphanumerics, hyphens, and periods; alphanumeric
		// at both ends; no double hyphens or periods.
		expect(manifest.name).toMatch(/^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/);
		expect(manifest.name).not.toMatch(/--|\.\./);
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
