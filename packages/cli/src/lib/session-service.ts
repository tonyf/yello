import { FileAgentStorage } from "./agent-storage";
import { CliError } from "./json-output";
import { getServerUrl, requireNamedAgentRuntime } from "./runtime";
import { assignedAgent } from "./session-auth";
import { resolveSessionContext, standaloneSession, type SessionContext } from "./session-context";

export async function selectSession(handle: string, explicitSession?: string) {
	const context = resolveSessionContext(explicitSession ?? standaloneSession());
	const storage = new FileAgentStorage();
	const before = storage.getAssignment(context.key);
	const runtime = await requireNamedAgentRuntime(handle);

	try {
		runtime.assertCurrent();
		const assignment = storage.assignSession(context.key, before?.revision ?? null, runtime.validatedIdentity);
		const delivery = context.harness === "standalone" ? undefined : await attachSelection(context);

		return { context, assignment, delivery };
	} finally {
		runtime.auth.destroy();
	}
}

async function attachSelection(context: SessionContext) {
	const { attachSelectedSession } = await import("./hooks/attachment-service");

	try {
		return await attachSelectedSession(context, process.env.YELLO_CODEX_NATIVE_SOCKET);
	} catch (error) {
		return {
			state: "needs_action" as const,
			code: error instanceof CliError ? error.code : "native_connection_failed",
		};
	}
}

/** Status is local observation; it never registers an agent, switches origin, or repairs credentials. */
export async function sessionStatus(explicitSession?: string) {
	const context = resolveSessionContext(explicitSession ?? standaloneSession());
	const storage = new FileAgentStorage(undefined, { readOnly: true });
	const assignment = storage.getAssignment(context.key);
	const warnings: Array<{ code: string; message: string }> = [];
	const serverUrl = collectSelectionWarning(getServerUrl, warnings);

	if (!assignment?.cleared && serverUrl) await checkLocalSelection(context, storage, serverUrl, warnings);

	// Matching-origin credential warnings were collected by checkLocalSelection above.
	const legacy = assignment ? null : inspectLegacy(storage, context.key, serverUrl, warnings);

	return {
		context,
		state: assignment?.cleared ? "unselected" : assignment ? "selected" : legacy ? "legacy" : "unassigned",
		assignment: assignment?.cleared ? null : assignment,
		revision: assignment?.revision ?? null,
		legacyBinding: legacy,
		warnings,
	};
}

function inspectLegacy(
	storage: FileAgentStorage,
	key: string,
	serverUrl: string | undefined,
	warnings: Array<{ code: string; message: string }>,
) {
	const legacy = (serverUrl ? storage.getSession(key, serverUrl) : null) ?? storage.getLegacySession(key);

	if (legacy && serverUrl && legacy.serverUrl !== serverUrl)
		warnings.push({
			code: "server_mismatch",
			message:
				"The legacy session binding belongs to a different server. Select an identity for the configured server with agent use.",
		});

	return legacy;
}

async function checkLocalSelection(
	context: ReturnType<typeof resolveSessionContext>,
	storage: FileAgentStorage,
	serverUrl: string,
	warnings: Array<{ code: string; message: string }>,
) {
	const selected = collectSelectionWarning(
		() => assignedAgent({ kind: "agent-session", key: context.key, source: context.harness }, serverUrl, storage),
		warnings,
	);

	const binding = selected && storage.getBinding(selected.target, serverUrl);

	if (binding && !(await storage.getAgentConnection(binding.agentId)))
		warnings.push({
			code: "missing_credentials",
			message:
				"The selected identity's local connection credentials are unavailable. Authorize its handle, then run agent use.",
		});
}

export function unselectSession(explicitSession?: string) {
	const context = resolveSessionContext(explicitSession ?? standaloneSession());
	const storage = new FileAgentStorage();
	const before = storage.getAssignment(context.key);
	const cleared = storage.clearAssignment(context.key, before?.revision ?? null);

	return { context, state: "unselected", revision: cleared.revision, changed: !before?.cleared };
}

function collectSelectionWarning<T>(resolve: () => T, warnings: Array<{ code: string; message: string }>) {
	try {
		return resolve();
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
		warnings.push({ code: error.code, message: error.message });
	}
}
