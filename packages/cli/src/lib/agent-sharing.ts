import { z } from "zod";
import { FileAgentStorage } from "./agent-storage";
import { AgentSharing, readDirectorySharing } from "./directory-sharing";
import { humanRequest } from "./human-agent-bootstrap";
import { FileHumanCredentialStorage } from "./human-auth-storage";
import { currentRecoveryCommand } from "./recovery-command";
import type { AgentRuntime } from "./runtime";
import { resolveSessionContext, standaloneSession } from "./session-context";

export async function sharingOrganizations(serverUrl: string) {
	if (!new FileHumanCredentialStorage().get(serverUrl)) return [];

	return z
		.array(z.object({ id: z.uuid(), name: z.string() }))
		.parse(await (await humanRequest(serverUrl, "/api/auth/organization/list")).json());
}

export function sharingDirectory(runtime: AgentRuntime): string {
	try {
		const context = resolveSessionContext(standaloneSession());
		const startup = new FileAgentStorage().getStartup(context.key);

		if (
			startup?.identity?.profileId === runtime.agent.id &&
			startup.serverUrl === runtime.serverUrl &&
			startup.directory
		)
			return startup.directory.path;
	} catch {
		/* Commands outside native startup use their current directory. */
	}

	return process.cwd();
}

export function directoryDefaultQuestion(directory: string, sharing: AgentSharing, serverUrl: string) {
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
		saveCommand: currentRecoveryCommand(args, serverUrl),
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
	await humanRequest(runtime.serverUrl, `/api/agents/${runtime.agent.id}`, "PATCH", sharing);
	runtime.assertCurrent();

	return runtime.api.self();
}
