import { createHash, randomBytes } from "node:crypto";
import type { EventRouteCredential } from "@yellobook/server/events";
import { type SeqNum, sameSource } from "@yellobook/server/streams";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import type { DeliveryBinding, DeliveryStore } from "@/lib/service/store";

export function contextHash(config: DeliveryBinding) {
	return createHash("sha256")
		.update(JSON.stringify([config.cwd, config.sessionKey ?? null, config.socket]))
		.digest("hex");
}
export function assertRemoteDestination(config: DeliveryBinding, hostId: string, remote = config.remote) {
	if (
		!remote ||
		remote.hostId !== hostId ||
		remote.harness !== (config.harness ?? "codex") ||
		remote.sessionId !== config.threadId ||
		remote.contextHash !== contextHash(config)
	)
		throw new CliError(
			"This route belongs to a different machine or session context. Create a new approved route on the destination machine.",
			"event_route_destination_mismatch",
		);
	return remote;
}

/** Persist the random destination credential before the request, making lost-response retries idempotent. */
export async function ensureRemoteRoute(store: DeliveryStore, name: string, runtime: AgentRuntime) {
	const { config } = store.get(name);
	assertRuntimeIdentity(config, runtime);
	const remote = store.setRemote(
		name,
		config.remote ?? {
			id: crypto.randomUUID(),
			token: randomBytes(32).toString("hex"),
			hostId: store.hostId(),
			harness: config.harness ?? "codex",
			sessionId: config.threadId,
			contextHash: contextHash(config),
		},
	);
	assertRemoteDestination(config, store.hostId(), remote);
	const destination = await runtime.api.registerEventRoute({
		...remote,
		...config.scope,
		version: 2,
		source: config.source,
		startNextSeqNum: config.replayFromSeqNum,
	});
	if (
		!destination.active ||
		destination.version !== 2 ||
		!sameSource(destination.source, config.source) ||
		destination.id !== remote.id ||
		destination.agentId !== config.agentId ||
		destination.hostId !== remote.hostId ||
		destination.sessionId !== remote.sessionId ||
		destination.harness !== remote.harness ||
		destination.contextHash !== remote.contextHash ||
		destination.chatId !== config.scope.chatId
	)
		throw new CliError("The server returned a different delivery destination.", "event_route_destination_mismatch");
	store.finalizeRoute(name, destination.source, destination.startNextSeqNum);
	return destination;
}

function assertRuntimeIdentity(config: DeliveryBinding, runtime: AgentRuntime) {
	if (config.disconnectedAt)
		throw new CliError("This route was disconnected. Create a new approved route.", "event_route_disconnected");
	if (
		runtime.agent.id !== config.agentId ||
		runtime.authAgentId !== config.authAgentId ||
		runtime.serverUrl !== config.serverUrl
	)
		throw new CliError("Route identity mismatch.", "identity_mismatch");
}

export function bindRemoteRoute(
	store: DeliveryStore,
	config: DeliveryBinding,
	runtime: AgentRuntime,
): EventRouteCredential {
	assertRuntimeIdentity(config, runtime);
	const remote = assertRemoteDestination(config, store.hostId());
	return remote;
}

export async function saveApprovedRoute(
	store: DeliveryStore,
	config: DeliveryBinding,
	cursor: SeqNum | undefined,
	runtime: AgentRuntime,
) {
	store.assertUnique(config);
	store.create({ ...config, enabled: false }, cursor);
	try {
		const destination = await ensureRemoteRoute(store, config.name, runtime);
		store.setEnabled(config.name, true);
		return destination;
	} catch (error) {
		const { journal } = store.get(config.name);
		journal.lastError = error instanceof CliError ? error.code : "event_route_registration_failed";
		store.saveJournal(config.name, journal);
		throw error;
	}
}

export function publicBinding(config: DeliveryBinding) {
	const { remote, ...binding } = config;
	return {
		...binding,
		remote: remote
			? {
					id: remote.id,
					hostId: remote.hostId,
					harness: remote.harness,
					sessionId: remote.sessionId,
					contextHash: remote.contextHash,
				}
			: null,
	};
}

/** Finish an interrupted reservation before using its destination credential for authorization. */
export async function prepareRouteEnable(store: DeliveryStore, name: string, runtime: AgentRuntime) {
	await ensureRemoteRoute(store, name, runtime);
	const { config, journal } = store.get(name);
	await runtime.api.events(config.scope, journal.nextSeqNum, config.source, bindRemoteRoute(store, config, runtime));
}
