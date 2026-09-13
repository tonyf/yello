import type { FileAgentStorage } from "@/lib/agent-storage";

/** Local diagnostics omit credentials, approval secrets, and remote error text. */
export function inspectStartupStatus(storage: FileAgentStorage, contextKey: string) {
	const record = storage.getStartup(contextKey);

	if (!record) return null;
	const revision = storage.getAssignment(contextKey)?.revision ?? null;

	if (revision !== (record.assignmentRevision ?? record.expectedRevision)) return null;
	const attempt = storage.getProvisioning(`explicit:${record.attemptId}`, record.serverUrl);
	const uncertain = attempt?.phase === "registering" && !attempt.agentId;

	return {
		attemptId: record.attemptId,
		serverUrl: record.serverUrl,
		phase: record.phase,
		provisioningPhase: attempt?.phase,
		runtimeId: attempt?.agentId,
		failure: uncertain ? { code: "registration_outcome_unknown" } : record.failure,
	};
}
