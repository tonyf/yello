import { signHostJWT } from "@auth/agent";
import type { RemoteRevocation } from "@/lib/agent-revocation";
import { FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";
import { YelloApi } from "@/lib/api";
import { createAgentAuthClient } from "@/lib/runtime";

async function retireRemote(
	storage: FileAgentStorage,
	serverUrl: string,
	agentId: string,
	profileId: string,
	assertCurrent: () => void,
) {
	const connection = await storage.getAgentConnection(agentId);
	const host = await storage.getHostIdentity();

	if (!connection || !host) throw new Error("Saved host authorization is unavailable for archive retirement.");

	const hostProof = await signHostJWT({
		hostKeypair: host.keypair,
		issuer: connection.hostId,
		audience: connection.issuer,
	});

	const auth = createAgentAuthClient(storage, {}, serverUrl);

	try {
		return await new YelloApi(serverUrl, auth, agentId, globalThis.fetch, assertCurrent).archiveSelf(
			profileId,
			hostProof,
		);
	} finally {
		auth.destroy();
	}
}

/** Retire only the ephemeral runtime provisioned for this archived thread. */
export async function expireArchivedAgent(
	contextKey: string,
	storage = new FileAgentStorage(),
	retire: typeof retireRemote = retireRemote,
): Promise<RemoteRevocation | undefined> {
	const attachment = storage.getNativeAttachment(contextKey);
	const startup = storage.getStartup(contextKey);
	const assignment = storage.getAssignment(contextKey);

	const selected =
		assignment && !assignment.cleared ? storage.getIdentity(assignment.handle, assignment.serverUrl) : null;

	if (!attachment && !startup?.identity && !selected) return;
	const identity = attachment?.identity ?? selected ?? startup?.identity;
	const serverUrl = attachment?.serverUrl ?? assignment?.serverUrl ?? startup?.serverUrl;
	const revision = attachment?.assignmentRevision ?? assignment?.revision ?? startup?.assignmentRevision;

	if (!identity?.profileId || !serverUrl || !revision)
		throw new Error("The archived thread's agent identity was not ready for revocation.");
	const { agentId } = identity;
	const provisioningKey = storage.findProvisioningForRuntime(agentId, serverUrl);

	const startedHere =
		startup?.serverUrl === serverUrl &&
		startup.identity?.agentId === agentId &&
		provisioningKey === resolveSessionKey(startup.attemptId).key;

	if (!startedHere && provisioningKey !== contextKey) return;

	const assertCurrent = () => {
		const current = storage.getNativeAttachment(contextKey);
		const assignment = storage.getAssignment(contextKey);

		if (
			(current && (current.identity.agentId !== agentId || current.assignmentRevision !== revision)) ||
			(attachment && !current) ||
			assignment?.revision !== revision ||
			assignment?.runtimeId !== agentId ||
			assignment?.cleared
		)
			throw new Error("The archived thread's agent assignment changed before revocation.");
	};

	assertCurrent();

	const result = await retire(storage, serverUrl, agentId, identity.profileId, assertCurrent);

	if (!result.retired) return;
	await storage.deleteAgentConnection(agentId);

	return { attempted: true, status: "confirmed" };
}
