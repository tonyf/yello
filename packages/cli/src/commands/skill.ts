import { define } from "gunshi";
import { bold, dim, green, printTable } from "../lib/format.js";
import {
	bundledSkillDir,
	bundledSkillMarkdown,
	installSkill,
	SKILL_NAME,
	type SkillInstallTarget,
} from "../lib/skill.js";

const skillCommand = define({
	name: "skill",
	description: "Show, install, or locate the agent skill for AI assistants",
	args: {
		action: {
			type: "positional",
			required: false,
			description: "show, install, or path (default: show)",
		},
		project: {
			type: "boolean",
			description: "Install into ./.claude/skills of the current project instead of ~/.claude/skills",
			default: false,
		},
		dir: {
			type: "string",
			description: "Install into a custom skills directory (for non-Claude agent harnesses)",
		},
	},
	run: async ({ values: flags }) => {
		const action = flags.action ?? "show";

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
