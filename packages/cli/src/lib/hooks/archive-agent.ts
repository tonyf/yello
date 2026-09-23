import { revokeRemote, type RemoteRevocation } from "@/lib/agent-revocation";
import { FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";

/** Retire only the ephemeral runtime provisioned for this archived thread. */
export async function expireArchivedAgent(
	contextKey: string,
	storage = new FileAgentStorage(),
	revoke: typeof revokeRemote = revokeRemote,
): Promise<RemoteRevocation | undefined> {
	const attachment = storage.getNativeAttachment(contextKey);

	if (!attachment) return;
	const identity = storage.getIdentity(attachment.identity.handle, attachment.serverUrl);

	if (attachment.identity.kind === "persistent" || identity?.kind === "persistent") return;
	const { agentId } = attachment.identity;
	const provisioningKey = storage.findProvisioningForRuntime(agentId, attachment.serverUrl);
	const startup = storage.getStartup(contextKey);

	const startedHere =
		startup?.serverUrl === attachment.serverUrl &&
		startup.identity?.agentId === agentId &&
		provisioningKey === resolveSessionKey(startup.attemptId).key;

	if (!startedHere && provisioningKey !== contextKey) return;

	const assertCurrent = () => {
		const current = storage.getNativeAttachment(contextKey);
		const assignment = storage.getAssignment(contextKey);

		if (
			current?.identity.agentId !== agentId ||
			current.assignmentRevision !== attachment.assignmentRevision ||
			assignment?.revision !== attachment.assignmentRevision ||
			assignment.cleared
		)
			throw new Error("The archived thread's agent assignment changed before revocation.");
	};

	const result = await revoke(storage, agentId, assertCurrent);

	if (result.status === "confirmed") await storage.deleteAgentConnection(agentId);

	return result;
}
