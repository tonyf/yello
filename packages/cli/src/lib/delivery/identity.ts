import { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { resolveSessionContext } from "@/lib/session-context";

export function deliveryIdentity(runtime: AgentRuntime) {
	return { serverUrl: runtime.serverUrl, agentId: runtime.agent.id, runtimeId: runtime.authAgentId };
}

export function assertDeliveryIdentity(expected: ReturnType<typeof deliveryIdentity>, supplied: unknown) {
	if (
		!supplied ||
		typeof supplied !== "object" ||
		!("serverUrl" in supplied) ||
		supplied.serverUrl !== expected.serverUrl ||
		!("agentId" in supplied) ||
		supplied.agentId !== expected.agentId ||
		!("runtimeId" in supplied) ||
		supplied.runtimeId !== expected.runtimeId
	)
		throw new CliError(
			"The coordinator belongs to a different agent, runtime, or server. Select its matching connection.",
			"delivery_identity_mismatch",
			403,
		);
}

/** Pin the native destination as well as the identity used to launch the coordinator. */
export function guardDeliveryContext(
	runtime: AgentRuntime,
	via: string,
	contextId: string,
	storage = new FileAgentStorage(),
) {
	if (via !== "codex" && via !== "claude") throw new CliError("via must be codex or claude", "invalid_arguments");
	const context = resolveSessionContext(
		undefined,
		via === "codex" ? { CODEX_THREAD_ID: contextId } : { CLAUDE_CODE_SESSION_ID: contextId },
	);
	const initial = storage.getAssignment(context.key);
	if (
		initial &&
		(initial.cleared ||
			initial.serverUrl !== runtime.serverUrl ||
			initial.identityId !== runtime.agent.id ||
			initial.runtimeId !== runtime.authAgentId)
	)
		throw new CliError(
			"The native session is unselected or assigned to a different identity. Run agent use in that session before starting delivery.",
			"delivery_identity_mismatch",
		);
	return () => {
		runtime.assertCurrent();
		if ((storage.getAssignment(context.key)?.revision ?? null) !== (initial?.revision ?? null))
			throw new CliError(
				"The native session assignment changed. Stop and restart delivery for its selected identity.",
				"assignment_changed",
			);
	};
}
