import { Username } from "@yellobook/server/username";
import { resolveSessionKey } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { standaloneSession } from "./session-context";

export type AgentHandle = { owner: string; username: string; handle: string };

let selectedAgent: AgentHandle | undefined;

export function parseAgentHandle(value: string): AgentHandle {
	const [owner, username, ...rest] = value.trim().replace(/^@/, "").toLowerCase().split("/");
	const parsedOwner = Username.safeParse(owner);
	const parsedUsername = Username.safeParse(username);

	if (rest.length > 0 || !parsedOwner.success || !parsedUsername.success) {
		throw new CliError("Use an agent handle in the form owner/agent.", "invalid_agent_handle");
	}

	return {
		owner: parsedOwner.data,
		username: parsedUsername.data,
		handle: `${parsedOwner.data}/${parsedUsername.data}`,
	};
}

export function selectAgent(value: string | undefined): void {
	selectedAgent = value ? parseAgentHandle(value) : undefined;
}

export function selectedAgentHandle(): AgentHandle | undefined {
	return selectedAgent;
}

export type AgentTarget =
	| { kind: "named-agent"; selected: AgentHandle; key: string; source: "identity" }
	| { kind: "agent-session"; key: string; source: string };

export function resolveAgentTarget(explicitSession?: string, useSelection = true): AgentTarget {
	const selected = useSelection ? selectedAgentHandle() : undefined;

	if (selected) return { kind: "named-agent", selected, key: `identity:${selected.handle}`, source: "identity" };

	return { kind: "agent-session", ...resolveSessionKey(explicitSession ?? standaloneSession()) };
}

export function resolveCommandIdentity(agent: boolean): "human" | "agent" {
	return agent || selectedAgentHandle() ? "agent" : "human";
}

/** Handles can change; a saved profile ID and runtime must still identify the same agent. */
export function assertSavedAgentIdentity(
	target: AgentTarget,
	saved: { agentId: string; profileId?: string },
	agent: { id: string; agentAuthId: string | null; handle: string },
): void {
	if (
		agent.agentAuthId !== saved.agentId ||
		(saved.profileId
			? agent.id !== saved.profileId
			: target.kind === "named-agent" && agent.handle !== target.selected.handle)
	)
		throw new CliError("Saved credentials resolve to a different agent identity.", "identity_mismatch");
}
