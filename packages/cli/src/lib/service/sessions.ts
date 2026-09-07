import { FileAgentStorage } from "@/lib/agent-storage";
import { resolveAgentTarget } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";
import { type DeliveryBinding, DeliveryStore, type LocalSession } from "@/lib/service/store";
import type { SessionHarness } from "@/lib/session-hook";

export function recordSession(harness: SessionHarness, threadId: string, cwd = process.cwd()) {
	const target = resolveAgentTarget();
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const binding = storage.getBinding(target, serverUrl);
	if (!binding) return null;
	const saved = storage.listIdentities(serverUrl).find((row) => row.agentId === binding.agentId);
	if (!saved?.profileId || !saved.handle) return null;
	const store = new DeliveryStore();
	try {
		return store.registerSession({
			harness,
			threadId,
			cwd,
			serverUrl,
			agentId: saved.profileId,
			authAgentId: saved.agentId,
			handle: saved.handle,
			agentName: saved.name ?? saved.handle,
			sessionKey: target.key,
		});
	} finally {
		store.close();
	}
}
export function assertSessionRoute(config: DeliveryBinding, session: LocalSession) {
	if (
		(config.harness ?? "codex") !== session.harness ||
		config.threadId !== session.threadId ||
		config.serverUrl !== session.serverUrl ||
		config.agentId !== session.agentId ||
		config.authAgentId !== session.authAgentId ||
		config.cwd !== session.cwd ||
		config.sessionKey !== session.sessionKey
	)
		throw new CliError("The session assignment changed. Create and approve a new route.", "session_route_changed");
}

export function assertSavedRoute(config: DeliveryBinding) {
	if (!config.sessionKey) return;
	const storage = new FileAgentStorage();
	const binding = storage.getSession(config.sessionKey, config.serverUrl);
	const identity = storage.listIdentities(config.serverUrl).find((row) => row.agentId === binding?.agentId);
	if (!binding || identity?.profileId !== config.agentId || binding.agentId !== config.authAgentId)
		throw new CliError("Session assignment changed or was removed.", "session_route_changed");
	const store = new DeliveryStore();
	try {
		const session = store
			.sessions()
			.find(
				(row) =>
					row.harness === (config.harness ?? "codex") &&
					row.threadId === config.threadId &&
					row.serverUrl === config.serverUrl,
			);
		if (!session) throw new CliError("Session is no longer registered.", "session_not_found");
		assertSessionRoute(config, session);
	} finally {
		store.close();
	}
}
