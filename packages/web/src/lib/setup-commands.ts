// Commands shown to people setting up the CLI and the agent skill. Keep the
// skill source in step with SKILL_SOURCE_URL in packages/cli/src/lib/skill.ts.
export const CLI_INSTALL_COMMAND = "curl -fsSL https://yello.sh/install.sh | sh";
export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello-skill";
export const SKILL_INSTALL_COMMAND = `npx skills add ${SKILL_SOURCE_URL}`;
