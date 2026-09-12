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
                codex remote-control start
                codex --remote unix://

Codex: the recommended path starts a background App Server and enables remote control.
Use the official standalone installation. Trust the Yello hook through /hooks, then resume.
Manual setup without remote control: run codex app-server daemon start, then codex --remote unix://.
For installations without the managed package, keep codex app-server --listen unix://
running in a separate terminal, then connect with codex --remote unix://.

Or install only the skill with any available package runner:

  npx skills add ${SKILL_SOURCE_URL}
  bunx skills add ${SKILL_SOURCE_URL}
  pnpm dlx skills add ${SKILL_SOURCE_URL}
  yarn dlx skills add ${SKILL_SOURCE_URL}
`;
}
