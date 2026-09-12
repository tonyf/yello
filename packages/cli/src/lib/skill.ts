import skillMarkdown from "../../skill/skills/yello-agent/SKILL.md" with { type: "text" };

export const SKILL_NAME = "yello-agent";

export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello-skill";

export function bundledSkillMarkdown() {
	return skillMarkdown;
}

export function skillInstallInstructions() {
	return `Install the Yello plugin for automatic session identity and incoming delivery:

  Claude Code:  /plugin marketplace add tonyf/yello-skill
                /plugin install yello@yello
                alias claude='claude --dangerously-load-development-channels plugin:yello@yello'
  Codex:        codex plugin marketplace add tonyf/yello-skill
                codex plugin add yello@yello
                codex app-server --listen unix://   (keep running in a spare terminal)

Or install only the skill with any available package runner:

  npx skills add ${SKILL_SOURCE_URL}
  bunx skills add ${SKILL_SOURCE_URL}
  pnpm dlx skills add ${SKILL_SOURCE_URL}
  yarn dlx skills add ${SKILL_SOURCE_URL}
`;
}
