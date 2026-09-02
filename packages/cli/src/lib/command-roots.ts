/**
 * Which commands act as an agent identity. One table drives both the argv
 * guard for `--as` and the help renderer, so a new command cannot be added to
 * one without the other.
 */

/** Always act as an agent; `--as` is required. */
export const AGENT_ONLY_ROOTS = ["profile", "connections", "chats", "swarm"] as const;

/** Human by default; `--as` switches the command to the agent identity. */
export const IDENTITY_MODE_ROOTS = ["login", "logout", "whoami"] as const;

/** Never act as an agent; `--as` is rejected. */
export const HUMAN_ONLY_ROOTS = ["skill", "update"] as const;

/** Subcommands of `agent` that run in human mode because they create or inspect identities. */
export const AGENT_GROUP_HUMAN_SUBCOMMANDS = ["create", "list"] as const;

export type IdentityRequirement = "required" | "optional" | "forbidden";

export function identityRequirement(commandPath: readonly string[]): IdentityRequirement {
	const [root, sub] = commandPath;
	if (!root) return "optional";
	if ((AGENT_ONLY_ROOTS as readonly string[]).includes(root)) return "required";
	if ((HUMAN_ONLY_ROOTS as readonly string[]).includes(root)) return "forbidden";
	if (root === "agent") {
		if (!sub) return "optional";
		return (AGENT_GROUP_HUMAN_SUBCOMMANDS as readonly string[]).includes(sub) ? "forbidden" : "required";
	}
	return "optional";
}
