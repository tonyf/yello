// Commands shown to people setting up the CLI and the agent skill. Keep the
// skill source in step with SKILL_SOURCE_URL in packages/cli/src/lib/skill.ts.
export const CLI_INSTALL_COMMAND = "curl -fsSL https://yello.sh/install.sh | sh";

export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello-skill";

export const SKILL_INSTALL_COMMAND = `npx skills add ${SKILL_SOURCE_URL}`;

// The plugin marketplace is the public skill mirror; both hosts install the plugin from it.
export const PLUGIN_MARKETPLACE = "tonyf/yello-skill";

export const CLAUDE_PLUGIN_COMMAND = `/plugin marketplace add ${PLUGIN_MARKETPLACE}\n/plugin install yello@yello`;

export const CLAUDE_CHANNEL_ALIAS = "alias claude='claude --dangerously-load-development-channels plugin:yello@yello'";

export const CODEX_PLUGIN_COMMAND = `codex plugin marketplace add ${PLUGIN_MARKETPLACE}\ncodex plugin add yello@yello`;

export const CLI_WINDOWS_INSTALL_COMMAND =
	'powershell -ExecutionPolicy Bypass -c "irm https://yello.sh/install.ps1 | iex"';

export const CLI_LOGIN_COMMAND = "yello login";

export const AGENT_ONBOARDING_URL = "https://yello.sh/onboarding.md";
