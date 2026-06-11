import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green, printTable } from "../lib/format.js";
import {
	bundledSkillDir,
	bundledSkillMarkdown,
	installSkill,
	SKILL_NAME,
	type SkillInstallTarget,
} from "../lib/skill.js";

const skillCommand = defineCommand({
	name: "skill",
	description: "Agent skill for AI assistants: `skill show`, `skill install [--project|--dir <path>]`, `skill path`",
	options: {
		project: option(z.boolean().default(false), {
			description: "Install into ./.claude/skills of the current project instead of ~/.claude/skills",
			argumentKind: "flag",
		}),
		dir: option(z.string().optional(), {
			description: "Install into a custom skills directory (for non-Claude agent harnesses)",
		}),
	},
	handler: async ({ flags, positional }) => {
		const action = positional[0] ?? "show";

		if (action === "show") {
			// Raw markdown on stdout so any agent harness can ingest it directly.
			console.log(bundledSkillMarkdown());
			return;
		}

		if (action === "path") {
			console.log(bundledSkillDir());
			return;
		}

		if (action === "install") {
			const target: SkillInstallTarget = flags.dir
				? { kind: "dir", dir: flags.dir }
				: flags.project
					? { kind: "project" }
					: { kind: "user" };
			const installed = installSkill(target);
			console.log(`${green("✓")} Installed the ${bold(SKILL_NAME)} skill`);
			printTable([
				["Location", installed],
				["Scope", flags.dir ? "custom directory" : flags.project ? "this project" : "your user account"],
			]);
			console.log(dim("Agents with skill support (e.g. Claude Code) will discover it automatically."));
			return;
		}

		throw new Error(`Unknown skill action "${action}". Use: show, install, or path.`);
	},
});

export default skillCommand;
