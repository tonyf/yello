import { agentVisibilityCapabilities } from "@yellobook/server/capabilities";
import { z } from "zod";
import { FileAgentStorage } from "./agent-storage";
import { cliCommand } from "./current-cli";
import { AgentSharing, readDirectorySharing } from "./directory-sharing";
import { CliError } from "./json-output";
import type { AgentRuntime } from "./runtime";
import { resolveSessionContext, standaloneSession, type SessionContext } from "./session-context";

export function sharingDirectory(runtime: AgentRuntime, explicitContext?: SessionContext): string {
	try {
		const context = explicitContext ?? resolveSessionContext(standaloneSession());
		runtime.assertCurrent();
		const storage = new FileAgentStorage();
		const directory = storage.getSessionDirectory(context.key, runtime.serverUrl);

		if (directory) return directory;
		const startup = storage.getStartup(context.key);

		if (
			startup?.identity?.profileId === runtime.agent.id &&
			startup.serverUrl === runtime.serverUrl &&
			startup.directory
		)
			return startup.directory.path;
	} catch (error) {
		if (explicitContext) throw error;
		/* Commands outside native startup use their current directory. */
	}

	if (explicitContext)
		throw new CliError(
			"This task has no verified working folder. Resume its host session before saving a folder default.",
			"sharing_directory_unavailable",
		);

	return process.cwd();
}

export function directoryDefaultQuestion(directory: string, sharing: AgentSharing) {
	try {
		const existing = readDirectorySharing(directory).sharing;

		if (existing?.visibility === sharing.visibility && existing.organizationId === sharing.organizationId)
			return null;
	} catch {
		/* Keep a successful permission change successful; saving reports config errors separately. */
	}

	const args = ["agent", "defaults", "--directory", directory, "--visibility", sharing.visibility];

	if (sharing.organizationId) args.push("--organization", sharing.organizationId);

	return {
		question: `Use ${sharing.visibility} visibility by default for all new chats started in ${JSON.stringify(directory)}?`,
		options: ["Yes, save for this folder", "No, only this chat"],
		saveCommand: cliCommand(args),
		instruction:
			"Ask this question with the host's native question tool. Run saveCommand only if the user chooses Yes. A dismissal leaves the folder default unchanged.",
	};
}

export async function changeAgentSharing(
	runtime: AgentRuntime,
	sharing: { visibility: AgentSharing["visibility"]; organizationId?: string | null },
) {
	AgentSharing.parse({
		...sharing,
		organizationId: sharing.organizationId === undefined ? runtime.agent.organizationId : sharing.organizationId,
	});
	runtime.assertCurrent();
	const required = agentVisibilityCapabilities(sharing);
	const status = await runtime.auth.agentStatus(runtime.authAgentId);

	const missing = required.filter(
		(capability) =>
			!status.agent_capability_grants.some(
				(grant) =>
					grant.capability === capability &&
					grant.status === "active" &&
					(!("expires_at" in grant) || Date.parse(z.string().safeParse(grant.expires_at).data ?? "") > Date.now()),
			),
	);

	runtime.assertCurrent();

	if (missing.length) {
		await runtime.auth.requestCapability({
			agentId: runtime.authAgentId,
			capabilities: missing,
			reason: `Change this Yello agent to ${sharing.visibility} visibility${sharing.organizationId ? ` in organization ${sharing.organizationId}` : ""}`,
		});
	}

	runtime.assertCurrent();
	let dispatched = false;

	try {
		const agent = await runtime.api.changeVisibility(sharing, () => {
			dispatched = true;
		});

		runtime.assertCurrent();

		return { ...agent, handle: runtime.agent.handle };
	} catch (error) {
		// A rejected request did not change sharing. A lost response or stale completion may have.
		if (
			!dispatched ||
			(error instanceof CliError &&
				error.status !== undefined &&
				error.status >= 400 &&
				error.status < 500 &&
				error.status !== 408)
		)
			throw error;
		throw uncertainVisibility(error, visibilityReceipt(runtime, sharing));
	}
}

export function visibilityReceipt(
	runtime: AgentRuntime,
	sharing: { visibility: AgentSharing["visibility"]; organizationId?: string | null },
) {
	return {
		server_url: runtime.serverUrl,
		agent_id: runtime.agent.id,
		handle: runtime.agent.handle,
		requested: { visibility: sharing.visibility, organization_id: sharing.organizationId },
	};
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- A visibility request may have committed before its response or completion guard failed.
export function uncertainVisibility(error: unknown, receipt: ReturnType<typeof visibilityReceipt>) {
	return new CliError(
		"Visibility outcome unknown. Inspect the original agent's profile before retrying. Do not apply this change to the newly selected agent automatically.",
		"visibility_outcome_unknown",
		undefined,
		{ ...receipt, cause: error instanceof CliError ? { code: error.code, details: error.details } : undefined },
	);
}
