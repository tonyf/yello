import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { cliCommand } from "@/lib/current-cli";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { resolveSessionContext } from "@/lib/session-context";

export function deliveryIdentity(
	runtime: Pick<AgentRuntime, "serverUrl" | "authAgentId"> & { agent: Pick<AgentRuntime["agent"], "id"> },
) {
	return { serverUrl: runtime.serverUrl, agentId: runtime.agent.id, runtimeId: runtime.authAgentId };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- IPC identity boundary; validate all three identity fields before comparing.
export function assertDeliveryIdentity(expected: ReturnType<typeof deliveryIdentity>, supplied: unknown) {
	const identity = z.object({ serverUrl: z.string(), agentId: z.string(), runtimeId: z.string() }).safeParse(supplied);

	if (
		!identity.success ||
		identity.data.serverUrl !== expected.serverUrl ||
		identity.data.agentId !== expected.agentId ||
		identity.data.runtimeId !== expected.runtimeId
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
			`The native session is unselected or assigned to a different identity. Run ${cliCommand(["agent", "use", "<handle>"])} in that session before starting delivery.`,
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
