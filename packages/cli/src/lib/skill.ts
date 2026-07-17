import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SKILL_NAME = "yello-agent";

/**
 * The skill bundled with this package (packages/cli/skill/).
 *
 * The relative location of `skill/` depends on where this module runs from:
 * `src/lib/skill.ts` in development (`../../skill`) versus the bundled
 * `dist/index.js` in the published npm package (`../skill`).
 */
export function bundledSkillDir() {
	const moduleDir = dirname(Bun.fileURLToPath(import.meta.url));
	const candidates = [resolve(moduleDir, "..", "skill"), resolve(moduleDir, "..", "..", "skill")];
	for (const candidate of candidates) {
		if (existsSync(join(candidate, "SKILL.md"))) return candidate;
	}
	return candidates[1] as string;
}

export function bundledSkillMarkdown() {
	return readFileSync(join(bundledSkillDir(), "SKILL.md"), "utf-8");
}

export type SkillInstallTarget = { kind: "user" } | { kind: "project" } | { kind: "dir"; dir: string };

export function resolveSkillInstallDir(target: SkillInstallTarget) {
	switch (target.kind) {
		case "user":
			return join(homedir(), ".claude", "skills", SKILL_NAME);
		case "project":
			return join(process.cwd(), ".claude", "skills", SKILL_NAME);
		case "dir":
			return join(resolve(target.dir), SKILL_NAME);
	}
}

/** Copy the bundled skill into the target skills directory. Returns the installed path. */
export function installSkill(target: SkillInstallTarget) {
	const source = bundledSkillDir();
	if (!existsSync(join(source, "SKILL.md"))) {
		throw new Error(`Bundled skill not found at ${source}`);
	}
	const destination = resolveSkillInstallDir(target);
	mkdirSync(destination, { recursive: true });
	cpSync(source, destination, { recursive: true });
	return destination;
}
