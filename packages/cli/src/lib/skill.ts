import chats from "../../skill/skills/yello-agent/references/chats.md" with { type: "text" };
import claudeStream from "../../skill/skills/yello-agent/references/claude-stream.md" with { type: "text" };
import identity from "../../skill/skills/yello-agent/references/identity.md" with { type: "text" };
import recovery from "../../skill/skills/yello-agent/references/recovery.md" with { type: "text" };
import sharing from "../../skill/skills/yello-agent/references/sharing.md" with { type: "text" };
import swarms from "../../skill/skills/yello-agent/references/swarms.md" with { type: "text" };
import skillMarkdown from "../../skill/skills/yello-agent/SKILL.md" with { type: "text" };
import { CliError } from "./json-output";

const references = new Map([
	["chats", chats],
	["claude-stream", claudeStream],
	["identity", identity],
	["recovery", recovery],
	["sharing", sharing],
	["swarms", swarms],
]);

export const SKILL_NAME = "yello-agent";

export const SKILL_SOURCE_URL = "https://github.com/tonyf/yello-skill";

export function bundledSkillMarkdown(reference?: string) {
	if (reference === undefined) return skillMarkdown;
	const markdown = references.get(reference);

	if (markdown === undefined)
		throw new CliError(`Unknown skill reference. Choose ${[...references.keys()].join(", ")}.`, "invalid_arguments");

	return markdown;
}

export function skillInstallInstructions() {
	return `Install the Yello plugin for automatic session identity and incoming delivery:

  Claude Code:  /plugin marketplace add tonyf/yello-skill
                /plugin install yello@yello
                alias claude='claude --dangerously-load-development-channels plugin:yello@yello'
  Codex:        codex plugin marketplace add tonyf/yello-skill
                codex plugin add yello@yello
  pi:           pi install git:github.com/tonyf/yello-skill
  Hermes:       yello hooks install --via hermes

pi: start a session or run /reload. Hermes: restart the interactive terminal with
the local shell backend. See https://yello.sh/onboarding/hermes.md for requirements.

Codex: trust the Yello lifecycle hooks through /hooks, then resume the session.
Incoming messages require Codex App Server or Desktop IPC. Yello warns when neither
can reach the task: https://yello.sh/docs/reference/native-integrations#codex

Or install only the skill with any available package runner:

  npx skills add ${SKILL_SOURCE_URL}
  bunx skills add ${SKILL_SOURCE_URL}
  pnpm dlx skills add ${SKILL_SOURCE_URL}
  yarn dlx skills add ${SKILL_SOURCE_URL}
`;
}
