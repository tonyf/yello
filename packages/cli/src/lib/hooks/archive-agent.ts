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

async function expireRemote(
	storage: FileAgentStorage,
	serverUrl: string,
	agentId: string,
	profileId: string,
	assertCurrent: () => void,
) {
	const auth = createAgentAuthClient(storage, {}, serverUrl);

	try {
		return await new YelloApi(serverUrl, auth, agentId, globalThis.fetch, assertCurrent).expireSelf(profileId);
	} finally {
		auth.destroy();
	}
}

/**
 * The runtime this thread's own startup provisioned. A persistent or explicitly
 * selected identity outlives the thread, so it resolves to nothing.
 */
function provisionedRuntime(contextKey: string, storage: FileAgentStorage, endedGeneration?: string | null) {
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
		throw new Error("The thread's agent identity was not ready for retirement.");
	const { agentId, profileId } = identity;
	const provisioningKey = storage.findProvisioningForRuntime(agentId, serverUrl);

	const startedHere =
		startup?.serverUrl === serverUrl &&
		startup.identity?.agentId === agentId &&
		provisioningKey === resolveSessionKey(startup.attemptId).key;

	if (!startedHere) return;

	const assertCurrent = () => {
		const current = storage.getNativeAttachment(contextKey);
		const assignment = storage.getAssignment(contextKey);

		if (
			(current && (current.identity.agentId !== agentId || current.assignmentRevision !== revision)) ||
			(attachment && !current) ||
			assignment?.revision !== revision ||
			assignment?.runtimeId !== agentId ||
			assignment?.cleared ||
			(endedGeneration !== undefined && (current?.connection.generation ?? null) !== endedGeneration)
		)
			throw new Error("The thread's agent assignment changed before retirement.");
	};

	assertCurrent();

	return { serverUrl, agentId, profileId, assertCurrent };
}

/** Retire only the ephemeral runtime provisioned for this archived thread. */
export async function expireArchivedAgent(
	contextKey: string,
	storage = new FileAgentStorage(),
	retire: typeof retireRemote = retireRemote,
): Promise<RemoteRevocation | undefined> {
	const runtime = provisionedRuntime(contextKey, storage);

	if (!runtime) return;
	const { serverUrl, agentId, profileId, assertCurrent } = runtime;
	const result = await retire(storage, serverUrl, agentId, profileId, assertCurrent);

	if (!result.retired) return;
	await storage.deleteAgentConnection(agentId);

	return { attempted: true, status: "confirmed" };
}

/**
 * Expire the runtime provisioned for this ended session. Its credentials stay
 * saved: resuming the session signs a request that reactivates the same runtime.
 * `endedGeneration` is the attachment's connector generation when the session
 * ended; a resume that attached again since then keeps its runtime.
 */
export async function expireEndedAgent(
	contextKey: string,
	endedGeneration: string | null,
	storage = new FileAgentStorage(),
	expire: typeof expireRemote = expireRemote,
) {
	const runtime = provisionedRuntime(contextKey, storage, endedGeneration);

	if (!runtime) return false;
	const { serverUrl, agentId, profileId, assertCurrent } = runtime;

	return (await expire(storage, serverUrl, agentId, profileId, assertCurrent)).expired;
}
