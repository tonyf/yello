import { FileAgentStorage } from "./agent-storage";
import { CliError } from "./json-output";
import { getServerUrl, requireNamedAgentRuntime } from "./runtime";
import { assignedAgent } from "./session-auth";
import { resolveSessionContext, standaloneSession } from "./session-context";

export async function selectSession(handle: string, explicitSession?: string) {
	const context = resolveSessionContext(explicitSession ?? standaloneSession());
	const storage = new FileAgentStorage();
	const before = storage.getAssignment(context.key);
	const runtime = await requireNamedAgentRuntime(handle);
	try {
		runtime.assertCurrent();
		const assignment = storage.assignSession(context.key, before?.revision ?? null, runtime.validatedIdentity);
		return { context, assignment };
	} finally {
		runtime.auth.destroy();
	}
}

/** Status is local observation; it never registers an agent, switches origin, or repairs credentials. */
export function sessionStatus(explicitSession?: string) {
	const context = resolveSessionContext(explicitSession ?? standaloneSession());
	const storage = new FileAgentStorage();
	const assignment = storage.getAssignment(context.key);
	const warnings: Array<{ code: string; message: string }> = [];
	let serverUrl: string | undefined;
	collectSelectionWarning(() => {
		serverUrl = getServerUrl();
	}, warnings);
	if (!assignment?.cleared && serverUrl) {
		const validatedServerUrl = serverUrl;
		collectSelectionWarning(
			() =>
				assignedAgent(
					{ kind: "agent-session", key: context.key, source: context.harness },
					validatedServerUrl,
					storage,
				),
			warnings,
		);
	}
	const legacy = !assignment && serverUrl ? storage.getSession(context.key, serverUrl) : null;
	return {
		context,
		state: assignment?.cleared ? "unselected" : assignment ? "selected" : legacy ? "legacy" : "unassigned",
		assignment: assignment?.cleared ? null : assignment,
		revision: assignment?.revision ?? null,
		legacyBinding: legacy,
		warnings,
	};
}

export function unselectSession(explicitSession?: string) {
	const context = resolveSessionContext(explicitSession ?? standaloneSession());
	const storage = new FileAgentStorage();
	const before = storage.getAssignment(context.key);
	const cleared = storage.clearAssignment(context.key, before?.revision ?? null);
	return { context, state: "unselected", revision: cleared.revision, changed: !before?.cleared };
}

function collectSelectionWarning(resolve: () => unknown, warnings: Array<{ code: string; message: string }>) {
	try {
		resolve();
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
		warnings.push({ code: error.code, message: error.message });
	}
}
