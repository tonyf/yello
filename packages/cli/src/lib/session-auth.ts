import type { FileAgentStorage } from "./agent-storage";
import { inspectStartupStatus } from "./hooks/startup-status";
import { type AgentTarget, parseAgentHandle } from "./identity";
import { CliError } from "./json-output";

export function unassignedSessionError(storage: FileAgentStorage, contextKey: string) {
	const startup = inspectStartupStatus(storage, contextKey);
	const pi = contextKey.startsWith("pi:");
	const hermes = contextKey.startsWith("hermes:");
	const native = pi || hermes || contextKey.startsWith("codex:") || contextKey.startsWith("claude:");

	const retry =
		pi || hermes
			? `run /yello-reconnect in ${hermes ? "Hermes" : "pi"}`
			: "resume this session so its startup hook can complete";

	const action = native
		? `Run yello agent status to inspect startup, then ${retry}. Keep the saved startup attempt; do not create a replacement identity.`
		: "Run yello agent use <owner/agent>, or use the worker environment returned by yello agent create.";

	return new CliError(`This session has no selected Yello agent. ${action}`, "session_unassigned", undefined, {
		contextKey,
		startup,
	});
}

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
