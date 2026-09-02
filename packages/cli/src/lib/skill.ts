import skillMarkdown from "../../skill/skills/yello-agent/SKILL.md" with { type: "text" };

export const SKILL_NAME = "yello-agent";
export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello/tree/main/packages/cli/skill/skills/yello-agent";

export function bundledSkillMarkdown() {
	return skillMarkdown;
}

export function skillInstallInstructions() {
	return `Install with any available package runner:

  npx skills add ${SKILL_SOURCE_URL}
  bunx skills add ${SKILL_SOURCE_URL}
  pnpm dlx skills add ${SKILL_SOURCE_URL}
  yarn dlx skills add ${SKILL_SOURCE_URL}
`;
}
