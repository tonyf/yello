import skillMarkdown from "../../skill/skills/yello-agent/SKILL.md" with { type: "text" };

declare const YELLO_BUILT_SKILL_SOURCE_URL: string | undefined;

export const SKILL_NAME = "yello-agent";
export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello/tree/main/packages/cli/skill/skills/yello-agent";

export function bundledSkillMarkdown() {
	return skillMarkdown;
}

export function configuredSkillSourceUrl() {
	const runtimeSourceUrl = process.env.YELLO_SKILL_SOURCE_URL?.trim();
	if (runtimeSourceUrl) return runtimeSourceUrl;

	const builtSourceUrl =
		typeof YELLO_BUILT_SKILL_SOURCE_URL === "string" ? YELLO_BUILT_SKILL_SOURCE_URL.trim() : undefined;
	return builtSourceUrl || SKILL_SOURCE_URL;
}

export function skillInstallInstructions(sourceUrl = configuredSkillSourceUrl()) {
	return `Install with any available package runner:

  npx skills add ${sourceUrl}
  bunx skills add ${sourceUrl}
  pnpm dlx skills add ${sourceUrl}
  yarn dlx skills add ${sourceUrl}
`;
}
