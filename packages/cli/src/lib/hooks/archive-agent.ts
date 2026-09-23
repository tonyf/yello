import { revokeRemote, type RemoteRevocation } from "@/lib/agent-revocation";
import { FileAgentStorage } from "@/lib/agent-storage";

/** Retire only the ephemeral runtime provisioned for this archived thread. */
export async function expireArchivedAgent(
	contextKey: string,
	storage = new FileAgentStorage(),
	revoke: typeof revokeRemote = revokeRemote,
): Promise<RemoteRevocation | undefined> {
	const attachment = storage.getNativeAttachment(contextKey);

	if (!attachment || attachment.identity.kind !== "ephemeral") return;
	const { agentId } = attachment.identity;

	if (storage.findProvisioningForRuntime(agentId, attachment.serverUrl) !== contextKey) return;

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
