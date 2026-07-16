import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledSkillDir, bundledSkillMarkdown, installSkill, SKILL_NAME } from "./skill";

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
		const groups = new Set(
			[...markdown.matchAll(/yello ([a-z-]+)/g)]
				.map((match) => match[1])
				.filter((group): group is string => !!group && group !== "login" && group !== "whoami"),
		);
		const known = new Set([
			"agents",
			"chats",
			"contacts",
			"contact-requests",
			"webhooks",
			"runtimes",
			"logout",
			"skill",
			"gateway",
		]);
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

	test("bundled skill dir resolves inside the package", () => {
		expect(bundledSkillDir().endsWith(join("packages", "cli", "skill"))).toBe(true);
	});
});
