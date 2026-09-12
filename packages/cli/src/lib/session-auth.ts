import type { FileAgentStorage } from "./agent-storage";
import { type AgentTarget, parseAgentHandle } from "./identity";
import { CliError } from "./json-output";

/** Explicit --as selection bypasses the context assignment; implicit selection never changes origin. */
export function assignedAgent(target: AgentTarget, serverUrl: string, storage: FileAgentStorage, allowMissing = false) {
	if (target.kind !== "agent-session") return { target, context: undefined };
	const assignment = storage.getAssignment(target.key);
	const context = { key: target.key, revision: assignment?.revision ?? null };

	if (!assignment) return { target, context };

	if (assignment.cleared)
		throw new CliError(
			"This session has no selected agent. Run yello agent use <owner/agent>.",
			"session_unselected",
		);

	if (assignment.serverUrl !== serverUrl)
		throw new CliError(
			`This session is assigned to ${assignment.serverUrl}. Set YELLO_SERVER_URL to that origin, or explicitly move it with agent use.`,
			"server_mismatch",
		);
	const identities = storage.listIdentities(serverUrl);

	const saved = identities.find(
		(identity) => identity.profileId === assignment.identityId && identity.agentId === assignment.runtimeId,
	);

	if (
		!saved &&
		identities.some(
			(identity) => identity.profileId === assignment.identityId || identity.handle === assignment.handle,
		)
	)
		throw new CliError(
			"The assigned identity now has different credentials. Run agent use to select them.",
			"identity_mismatch",
		);

	if (!saved && !allowMissing)
		throw new CliError(
			"The assigned identity's credentials are unavailable. Authorize its handle, then run agent use.",
			"missing_credentials",
		);
	const selected = parseAgentHandle(saved?.handle ?? assignment.handle);

	return {
		target: {
			kind: "named-agent" as const,
			selected,
			key: `identity:${selected.handle}`,
			source: "identity" as const,
		},
		context,
	};
}
