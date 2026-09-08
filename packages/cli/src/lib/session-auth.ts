import type { FileAgentStorage } from "./agent-storage";
import { type AgentTarget, parseAgentHandle } from "./identity";
import { CliError } from "./json-output";
import { readSessionAssignment } from "./session-store";

/** Only a verified main-session invocation may reuse the former Claude session key. Children never inherit it. */
export function legacyAuthTarget(target: AgentTarget, serverUrl: string, storage: FileAgentStorage): AgentTarget {
	if (target.kind !== "agent-session") return target;
	const main = /^claude:([^:]+):main$/.exec(target.key);
	if (!main || storage.getSession(target.key, serverUrl)) return target;
	const key = `claude:${main[1]}`;
	return storage.getSession(key, serverUrl) ? { ...target, key } : target;
}

/** Auth operations follow the selected identity using the existing named-identity workflow. */
export function assignedAuthTarget(target: AgentTarget, serverUrl: string, storage: FileAgentStorage): AgentTarget {
	if (target.kind !== "agent-session") return target;
	const assignment = readSessionAssignment(target.key, serverUrl);
	if (!assignment)
		return storage.getProvisioning(target.key, serverUrl) ? target : legacyAuthTarget(target, serverUrl, storage);
	if (assignment.state === "switching")
		throw new CliError(
			"Complete the pending identity switch before changing authorization.",
			"identity_switch_pending",
		);
	const identities = storage.listIdentities(serverUrl);
	const saved = identities.find(
		({ profileId, agentId }) => profileId === assignment.identityId && agentId === assignment.runtimeId,
	);
	if (!identities.some(({ profileId }) => profileId === assignment.identityId))
		throw new CliError(
			"The assigned identity's credentials are unavailable. Authorize its current handle with --as, then run agent use.",
			"missing_credentials",
		);
	if (!saved)
		throw new CliError(
			"The identity now uses different runtime credentials. Run agent use to select them explicitly.",
			"identity_mismatch",
		);
	const selected = parseAgentHandle(saved.handle);
	return { kind: "named-agent", key: `identity:${selected.handle}`, source: "identity", selected };
}
