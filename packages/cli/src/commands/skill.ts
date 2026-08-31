import { define } from "gunshi";
import { bold, green } from "../lib/format.js";
import { CliError, prettyArg, printDocument, success } from "../lib/json-output.js";
import { bundledSkillMarkdown, installSkill, SKILL_NAME, type SkillInstallTarget } from "../lib/skill.js";
import { defineGroup } from "./group.js";

const showCommand = define({
	name: "show",
	description: "Print the bundled agent skill as Markdown",
	run: () => {
		process.stdout.write(bundledSkillMarkdown());
	},
});

const installCommand = define({
	name: "install",
	description: "Install the bundled agent skill",
	args: {
		project: {
			type: "boolean",
			default: false,
			description: "Install under ./.claude/skills",
		},
		dir: { type: "string", description: "Install under a custom skills directory" },
		pretty: prettyArg,
	},
	run: ({ values: flags }) => {
		if (flags.project && flags.dir) throw new CliError("Use only one of --project or --dir.", "invalid_arguments");
		const target: SkillInstallTarget = flags.dir
			? { kind: "dir", dir: flags.dir }
			: flags.project
				? { kind: "project" }
				: { kind: "user" };
		const path = installSkill(target);
		const data = { name: SKILL_NAME, path, scope: flags.dir ? "custom" : flags.project ? "project" : "user" };
		if (flags.pretty) console.log(`${green("✓")} Installed ${bold(SKILL_NAME)} at ${path}`);
		else printDocument(success("skill.install", data));
	},
});

export default defineGroup({
	name: "skill",
	description: "Show or install the bundled agent skill",
	commands: [installCommand, showCommand],
});
