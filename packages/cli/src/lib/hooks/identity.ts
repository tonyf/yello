import { acquireLoginLease, type FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import { friendlyAgentUsername } from "@/lib/agent-username";
import { YelloApi } from "@/lib/api";
import { provisionAssignedAgent } from "@/lib/assigned-agent";
import { readDirectorySharing } from "@/lib/directory-sharing";
import { getHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import { createAgentAuthClient } from "@/lib/runtime";
import type { SessionContext } from "@/lib/session-context";

export async function startupLease(contextKey: string, signal: AbortSignal) {
	for (;;) {
		signal.throwIfAborted();

		try {
			return acquireLoginLease(`startup:${contextKey}`, "native-startup");
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "login_in_progress") throw error;
			await requestDelay(50, signal);
		}
	}
}

export function inspectStartup(storage: FileAgentStorage, contextKey: string, serverUrl: string) {
	const record = storage.getStartup(contextKey);
	const assignment = storage.getAssignment(contextKey);

	if (assignment?.cleared) return { skipped: true as const };

	if (!record) {
		if (assignment || storage.hasContextBinding(contextKey)) return { skipped: true as const };

		return { skipped: false as const, record: null };
	}

	if (record.version !== 1 || record.serverUrl !== serverUrl)
		throw new CliError(
			"Restore this thread's original Yello server or explicitly select an identity.",
			"startup_server_changed",
		);

	if ((assignment?.revision ?? null) !== (record.assignmentRevision ?? record.expectedRevision))
		return { skipped: true as const };

	return { skipped: false as const, record };
}

export async function startIdentity(
	storage: FileAgentStorage,
	context: SessionContext,
	serverUrl: string,
	existing: StartupRecord | null,
	connection: NonNullable<StartupRecord["connection"]>,
	cwd = process.cwd(),
) {
	let record = existing;

	if (!record) {
		const directory = readDirectorySharing(cwd);

		if (!(await getHumanSession(serverUrl)))
			throw new CliError("Run yello login, then start or resume this thread.", "missing_human_session");
		const name = `${context.harness} ${context.key.slice(-8)}`;
		const username = friendlyAgentUsername([name]);
		record = storage.reserveStartup(
			{
				version: 1,
				contextKey: context.key,
				serverUrl,
				attemptId: `agent-${crypto.randomUUID()}`,
				phase: "reserved",
				expectedRevision: null,
				connection,
				directory,
			},
			{
				name,
				username,
				phase: "ready",
				sharing: directory.sharing ?? { visibility: "private", organizationId: null },
				identities: storage.listIdentities(serverUrl).filter(({ handle }) => handle.split("/").at(-1) === username),
			},
		);
	}

	storage.setStartupConnection(context.key, record.assignmentRevision ?? record.expectedRevision, connection);

	if (record.phase === "reserved") {
		await provisionAssignedAgent({ session: record.attemptId, serverUrl, emit: false, nonInteractive: true });
		record = storage.getStartup(context.key);
	}

	if (!record?.identity)
		throw new CliError("Inspect the saved provisioning attempt before retrying startup.", "startup_incomplete");
	await verifyStartupIdentity(storage, record);

	if (!record.assignmentRevision) {
		storage.assignSession(context.key, record.expectedRevision, record.identity, record.attemptId);
		record = storage.getStartup(context.key);
	}

	if (!record?.assignmentRevision)
		throw new CliError("Select an identity explicitly with yello agent use.", "assignment_changed");

	return { ...record, connection };
}

export async function verifyStartupIdentity(storage: FileAgentStorage, record: StartupRecord) {
	const identity = record.identity;

	if (!identity) throw new CliError("Startup has no verified identity.", "startup_incomplete");

	const target = {
		kind: "named-agent" as const,
		key: `identity:${identity.handle}`,
		source: "identity" as const,
		selected: {
			handle: identity.handle,
			owner: identity.handle.split("/")[0] ?? "",
			username: identity.handle.split("/")[1] ?? "",
		},
	};

	const context = { key: record.contextKey, revision: record.assignmentRevision ?? record.expectedRevision };
	storage.assertSelectionCurrent(target, record.serverUrl, identity, context);
	const auth = createAgentAuthClient(storage, {}, record.serverUrl);

	try {
		const profile = await new YelloApi(record.serverUrl, auth, identity.agentId).self();

		if (
			profile.id !== identity.profileId ||
			profile.agentAuthId !== identity.agentId ||
			profile.handle !== identity.handle
		)
			throw new CliError(
				"Startup credentials no longer match this identity. Select an identity explicitly.",
				"identity_mismatch",
			);
		storage.assertSelectionCurrent(target, record.serverUrl, identity, context);

		return profile;
	} finally {
		auth.destroy();
	}
}
