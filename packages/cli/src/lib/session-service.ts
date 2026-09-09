import { FileAgentStorage } from "./agent-storage";
import { CliError } from "./json-output";
import { getServerUrl, requireNamedAgentRuntime } from "./runtime";
import { assignedAgent } from "./session-auth";
import { resolveSessionContext } from "./session-context";

export async function selectSession(handle: string, explicitSession?: string) {
	const context = resolveSessionContext(explicitSession);
	const storage = new FileAgentStorage();
	const before = storage.getAssignment(context.key);
	const runtime = await requireNamedAgentRuntime(handle);
	try {
		runtime.assertCurrent();
		const identity = storage.getIdentity(runtime.agent.handle, runtime.serverUrl);
		if (!identity) throw new CliError("Selected credentials changed. Retry agent use.", "identity_mismatch");
		const assignment = storage.assignSession(context.key, before?.revision ?? null, identity);
		return { context, assignment };
	} finally {
		runtime.auth.destroy();
	}
}

/** Status is local observation; it never registers an agent, switches origin, or repairs credentials. */
export function sessionStatus(explicitSession?: string) {
	const context = resolveSessionContext(explicitSession);
	const storage = new FileAgentStorage();
	const assignment = storage.getAssignment(context.key);
	const warnings: Array<{ code: string; message: string }> = [];
	if (assignment) {
		try {
			assignedAgent({ kind: "agent-session", key: context.key, source: context.harness }, getServerUrl(), storage);
		} catch (error) {
			if (!(error instanceof CliError)) throw error;
			warnings.push({ code: error.code, message: error.message });
		}
	}
	return { context, assignment, warnings };
}
