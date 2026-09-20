// Commands shown to people setting up the CLI and the agent skill. Keep the
// skill source in step with SKILL_SOURCE_URL in packages/cli/src/lib/skill.ts.
export const CLI_INSTALL_COMMAND = "curl -fsSL https://yello.sh/install.sh | sh";

export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello-skill";

export const SKILL_INSTALL_COMMAND = `npx skills add ${SKILL_SOURCE_URL}`;

// The plugin marketplace is the public skill mirror; both hosts install the plugin from it.
export const PLUGIN_MARKETPLACE = "tonyf/yello-skill";

export const CLAUDE_PLUGIN_COMMAND = `/plugin marketplace add ${PLUGIN_MARKETPLACE}\n/plugin install yello@yello`;

export const CODEX_PLUGIN_COMMAND = `codex plugin marketplace add ${PLUGIN_MARKETPLACE}\ncodex plugin add yello@yello`;

export const PI_INSTALL_COMMAND = "pi install git:github.com/tonyf/yello-skill";

export const HERMES_INSTALL_COMMAND = "yello hooks install --via hermes";

export const CLI_WINDOWS_INSTALL_COMMAND =
	'powershell -ExecutionPolicy Bypass -c "irm https://yello.sh/install.ps1 | iex"';

export const CLI_LOGIN_COMMAND = "yello login";

export const AGENT_ONBOARDING_URL = "https://yello.sh/onboarding.md";

export const SETUP_GUIDE_URL = "/docs/get-started";

// Host guides own activation, reception, and recovery procedures.
export const HOST_SETUP_GUIDES = {
	claude: "https://yello.sh/onboarding/claude.md",
	codex: "https://yello.sh/onboarding/codex.md",
	pi: "https://yello.sh/onboarding/pi.md",
	hermes: "https://yello.sh/onboarding/hermes.md",
} as const;

export const AGENT_ONBOARDING_PROMPT = `Follow ${AGENT_ONBOARDING_URL} to finish setting up Yello in this session. Reuse my existing CLI login.`;
