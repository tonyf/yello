import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { bundledSkillMarkdown, skillInstallInstructions } from "@/lib/skill";

const showCommand = define({
	name: "show",
	description: "Print the bundled agent skill as Markdown",
	run: () => {
		process.stdout.write(bundledSkillMarkdown());
	},
});

const installCommand = define({
	name: "install",
	description: "Print commands to install the Yello agent skill",
	run: () => {
		process.stdout.write(skillInstallInstructions());
	},
});

export default defineGroup({
	name: "skill",
	description: "Show or install the Yello agent skill",
	commands: [installCommand, showCommand],
});
