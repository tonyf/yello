import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledPluginDir, bundledSkillDir, bundledSkillMarkdown, installSkill, SKILL_NAME } from "./skill";

describe("agent skill", () => {
	test("bundled skill exists with valid frontmatter", () => {
		const markdown = bundledSkillMarkdown();
		expect(markdown.startsWith("---\n")).toBe(true);
		expect(markdown).toContain(`name: ${SKILL_NAME}`);
		expect(markdown).toContain("description:");
		// JSON-first guidance is the core integration contract for agents.
		expect(markdown).toContain("--json");
	});

	test("skill references only commands that exist", () => {
		const markdown = bundledSkillMarkdown();
		// Every `yello <group>` mentioned in the skill must be a real command group.
		// The leading [a-z] keeps global flags such as `yello --llms` out of the match.
		const groups = new Set(
			[...markdown.matchAll(/yello ([a-z][a-z-]*)/g)]
				.map((match) => match[1])
				.filter((group): group is string => !!group && group !== "login" && group !== "whoami"),
		);
		const known = new Set(["agents", "chats", "contacts", "contact-requests", "logout", "skill", "gateway"]);
		for (const group of groups) {
			expect(known.has(group), `unknown command group in SKILL.md: yello ${group}`).toBe(true);
		}
	});

	test("installs into a custom directory", () => {
		const dir = mkdtempSync(join(tmpdir(), "yello-skill-"));
		try {
			const installed = installSkill({ kind: "dir", dir });
			expect(installed).toBe(join(dir, SKILL_NAME));
			expect(existsSync(join(installed, "SKILL.md"))).toBe(true);
			expect(readFileSync(join(installed, "SKILL.md"), "utf-8")).toBe(bundledSkillMarkdown());
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("bundled plugin and skill dirs resolve inside the package", () => {
		expect(bundledPluginDir().endsWith(join("packages", "cli", "skill"))).toBe(true);
		expect(bundledSkillDir().endsWith(join("skill", "skills", SKILL_NAME))).toBe(true);
	});

	test("plugin manifest conforms to the Agent Plugins standard", () => {
		const manifest = JSON.parse(readFileSync(join(bundledPluginDir(), "plugin.json"), "utf-8")) as {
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
