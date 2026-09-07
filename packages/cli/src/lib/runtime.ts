import { execFile } from "node:child_process";
import { platform } from "node:os";
import { AgentAuthClient, type AgentStatus, type ApprovalInfo, detectHostName, detectTool } from "@auth/agent";
import { FileAgentStorage, hasLegacyCredentials } from "@/lib/agent-storage";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { type Capability, DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { type AgentTarget, assertSavedAgentIdentity, parseAgentHandle, resolveAgentTarget } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";
import { legacyAuthTarget } from "@/lib/session-auth";
import { resolveSessionContext } from "@/lib/session-context";
import { openSessions, readSessionAssignment } from "@/lib/session-store";
import type { SessionAssignment } from "@/lib/session-types";

const DEFAULT_SERVER_URL = "https://yello.sh";

/** Resolve lazily so configuration failures use the CLI's structured error path. */
export function getServerUrl(): string {
	return normalizeServerUrl(process.env.YELLO_SERVER_URL ?? DEFAULT_SERVER_URL);
}

export const WORKFLOW_CAPABILITIES: readonly Capability[] = DEFAULT_AGENT_CAPABILITIES;

export { parseAgentHandle, selectAgent, selectedAgentHandle } from "@/lib/identity";

/** Keep the deadline active for both fetch and subsequent response-body reads. */
export function withAgentAuthRequestTimeout(
	fetchFn: typeof globalThis.fetch,
	timeoutMs = 10_000,
): typeof globalThis.fetch {
	return withRequestTimeout(fetchFn, timeoutMs);
}

export type AgentRuntime = {
	serverUrl: string;
	auth: AgentAuthClient;
	api: YelloApi;
	authAgentId: string;
	agent: AgentSelf;
	assignment?: SessionAssignment;
};

export type AgentAuthCallbacks = {
	onApprovalRequired?: (info: ApprovalInfo) => void | Promise<void>;
	onApprovalStatusChange?: (status: AgentStatus) => void | Promise<void>;
};

export function createAgentAuthClient(
	storage: FileAgentStorage,
	callbacks: AgentAuthCallbacks = {},
	serverUrl = getServerUrl(),
): AgentAuthClient {
	return new AgentAuthClient({
		storage,
		urls: [serverUrl],
		fetch: withAgentAuthRequestTimeout(globalThis.fetch),
		hostName: detectHostName(),
		approvalTimeoutMs: 10 * 60 * 1000,
		...callbacks,
	});
}

export function defaultRuntimeName(): string {
	return detectTool()?.name ?? "Yello agent";
}

function requireSavedBinding(
	storage: FileAgentStorage,
	serverUrl: string,
	target: AgentTarget,
): NonNullable<ReturnType<FileAgentStorage["getSession"]>> {
	const binding = storage.getBinding(target, serverUrl);
	if (binding) return binding;
	if (target.kind === "named-agent") {
		const selectedAgent = target.selected;
		const available = storage.listIdentities(serverUrl).map(({ handle }) => handle);
		throw new CliError(
			`No credentials are saved for ${selectedAgent.handle}. Run \`yello --as ${selectedAgent.handle} login\`.`,
			"unknown_identity",
			undefined,
			{ handle: selectedAgent.handle, available },
		);
	}
	if (hasLegacyCredentials()) {
		throw new CliError(
			"Legacy Yello credentials are not used by CLI 0.2. Run `yello login --agent` to authorize this agent session.",
			"legacy_credentials",
		);
	}
	throw new CliError("Not authorized as an agent. Run `yello login --agent`.", "not_authenticated");
}

async function assignmentBinding(storage: FileAgentStorage, serverUrl: string, assignment: SessionAssignment | null) {
	if (!assignment) return null;
	if (assignment.state === "switching")
		throw new CliError(
			"Complete the pending identity switch with agent use before running agent commands.",
			"identity_switch_pending",
		);
	if (!(await storage.getAgentConnection(assignment.runtimeId)))
		throw new CliError(
			"The assigned agent is logged out. Run agent use or login to authorize it again.",
			"not_authenticated",
		);
	const catalog = storage
		.listIdentities(serverUrl)
		.find((record) => record.profileId === assignment.identityId && record.agentId === assignment.runtimeId);
	if (!catalog)
		throw new CliError(
			"The assigned runtime's identity record is unavailable or changed. Inspect agent status and select authorized credentials with agent use.",
			"identity_mismatch",
		);
	return {
		binding: catalog,
		target: {
			kind: "named-agent",
			key: `identity:${catalog.handle}`,
			source: "identity",
			selected: parseAgentHandle(catalog.handle),
		} as AgentTarget,
	};
}

function validateAssignment(
	assignment: SessionAssignment | null,
	agent: AgentSelf,
	target: AgentTarget,
	serverUrl: string,
) {
	if (!assignment) return;
	if (
		agent.id !== assignment.identityId ||
		agent.agentAuthId !== assignment.runtimeId ||
		readSessionAssignment(target.key, serverUrl)?.revision !== assignment.revision
	)
		throw new CliError(
			"The session assignment changed during identity lookup. Retry the command.",
			"assignment_changed",
		);
}

function importSession(target: AgentTarget, serverUrl: string, agent: AgentSelf, runtimeId: string) {
	if (target.kind !== "agent-session") return null;
	const context = resolveSessionContext();
	if (context.key !== target.key) return null;
	const sessions = openSessions();
	try {
		return sessions.importLegacy({ context, serverUrl, identityId: agent.id, runtimeId, handle: agent.handle });
	} finally {
		sessions.close();
	}
}

export async function requireAgentRuntime(
	callbacks: AgentAuthCallbacks = {},
	explicitTarget?: AgentTarget,
): Promise<AgentRuntime> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const target = explicitTarget ?? resolveAgentTarget();
	let assignment = target.kind === "agent-session" ? readSessionAssignment(target.key, serverUrl) : null;
	const selected = await assignmentBinding(storage, serverUrl, assignment);
	const bindingTarget = assignment ? target : legacyAuthTarget(target, serverUrl, storage);
	const binding = selected?.binding ?? requireSavedBinding(storage, serverUrl, bindingTarget);

	const connection = await storage.getAgentConnection(binding.agentId);
	if (!connection) {
		storage.deleteBinding(bindingTarget, serverUrl, binding.agentId);
		throw new CliError(
			"Saved agent credentials are unavailable. Run `yello login --agent` again.",
			"missing_credentials",
		);
	}

	const auth = createAgentAuthClient(storage, callbacks, serverUrl);
	const api = new YelloApi(serverUrl, auth, binding.agentId);
	let agent: AgentSelf;
	try {
		agent = await api.self();
	} catch (error) {
		auth.destroy();
		if (error instanceof CliError && (error.status === 401 || error.status === 403)) {
			throw new CliError(
				"Agent authorization expired or was revoked. Run `yello login --agent` again.",
				"auth_expired",
				error.status,
			);
		}
		throw error;
	}

	try {
		assertSavedAgentIdentity(target, binding, agent);
		validateAssignment(assignment, agent, target, serverUrl);
		const refreshTarget = selected?.target ?? bindingTarget;
		storage.refreshIdentity(refreshTarget, serverUrl, binding, {
			handle: agent.handle,
			name: agent.name,
			kind: agent.kind,
			profileId: agent.id,
		});
		if (!assignment) assignment = importSession(target, serverUrl, agent, binding.agentId);
	} catch (error) {
		auth.destroy();
		throw error;
	}

	return {
		serverUrl,
		auth,
		api,
		authAgentId: binding.agentId,
		agent,
		...(assignment ? { assignment } : {}),
	};
}

export async function requireNamedAgentRuntime(handle: string): Promise<AgentRuntime> {
	const selected = parseAgentHandle(handle);
	return requireAgentRuntime(
		{},
		{ kind: "named-agent", key: `identity:${selected.handle}`, source: "identity", selected },
	);
}

/** Run one authenticated operation and always release the Agent Auth client. */
export async function withAgentRuntime<T>(
	operation: (runtime: AgentRuntime) => T | Promise<T>,
	callbacks: AgentAuthCallbacks = {},
): Promise<T> {
	const runtime = await requireAgentRuntime(callbacks);
	try {
		return await operation(runtime);
	} finally {
		runtime.auth.destroy();
	}
}

export function runtimeMeta(runtime: Pick<AgentRuntime, "agent" | "serverUrl">) {
	return { serverUrl: runtime.serverUrl, agentId: runtime.agent.id, handle: runtime.agent.handle };
}

export function cleanHandle(value: string): string {
	const handle = value.trim().replace(/^@/, "");
	if (!handle || handle.startsWith("/") || handle.endsWith("/") || handle.split("/").length > 2) {
		throw new CliError("Use @person or owner/agent.", "invalid_handle");
	}
	return handle;
}

export function requireAgentHandle(value: string): { owner: string; username: string } {
	return parseAgentHandle(value);
}

export function openUrl(url: string): void {
	if (platform() === "darwin") {
		execFile("open", [url]);
		return;
	}
	if (platform() === "win32") {
		execFile("rundll32.exe", ["url.dll,FileProtocolHandler", url]);
		return;
	}
	execFile("xdg-open", [url]);
}
