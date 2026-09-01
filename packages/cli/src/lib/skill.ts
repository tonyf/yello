import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import skillMarkdown from "../../skill/skills/yello-agent/SKILL.md" with { type: "text" };

export const SKILL_NAME = "yello-agent";

export function bundledSkillMarkdown() {
	return skillMarkdown;
}

export type SkillInstallTarget = { kind: "user" } | { kind: "project" } | { kind: "dir"; dir: string };

function resolveSkillInstallDir(target: SkillInstallTarget) {
	switch (target.kind) {
		case "user":
			return join(homedir(), ".claude", "skills", SKILL_NAME);
		case "project":
			return join(process.cwd(), ".claude", "skills", SKILL_NAME);
		case "dir":
			return join(resolve(target.dir), SKILL_NAME);
	}
}

/** Write the build-time embedded skill into the target directory. */
export function installSkill(target: SkillInstallTarget) {
	const destination = resolveSkillInstallDir(target);
	mkdirSync(destination, { recursive: true });
	writeFileSync(join(destination, "SKILL.md"), skillMarkdown, "utf-8");
	return destination;
}
