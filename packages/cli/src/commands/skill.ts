import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { bundledSkillMarkdown, skillInstallInstructions } from "@/lib/skill";

const showCommand = define({
	name: "show",
	description: "Print the bundled agent skill or a task reference as Markdown",
	args: { reference: { type: "string", description: "Read one reference named in the skill" } },
	run: ({ values }) => {
		process.stdout.write(bundledSkillMarkdown(values.reference));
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
