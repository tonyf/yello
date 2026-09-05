import { execFile } from "node:child_process";
import { platform } from "node:os";
import { AgentAuthClient, type AgentStatus, type ApprovalInfo, detectHostName, detectTool } from "@auth/agent";
import { Username } from "@yellobook/server/username";
import { FileAgentStorage, hasLegacyCredentials, resolveSessionKey } from "@/lib/agent-storage";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { type Capability, DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { CliError } from "@/lib/json-output";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";

const DEFAULT_SERVER_URL = "https://yello.sh";

/** Resolve lazily so configuration failures use the CLI's structured error path. */
export function getServerUrl(): string {
	return normalizeServerUrl(process.env.YELLO_SERVER_URL ?? DEFAULT_SERVER_URL);
}

export const WORKFLOW_CAPABILITIES: readonly Capability[] = DEFAULT_AGENT_CAPABILITIES;

export type AgentHandle = { owner: string; username: string; handle: string };

let selectedAgent: AgentHandle | undefined;

export function parseAgentHandle(value: string): AgentHandle {
	const [owner, username, ...rest] = value.trim().replace(/^@/, "").toLowerCase().split("/");
	const parsedOwner = Username.safeParse(owner);
	const parsedUsername = Username.safeParse(username);
	if (rest.length > 0 || !parsedOwner.success || !parsedUsername.success) {
		throw new CliError("Use an agent handle in the form owner/agent.", "invalid_agent_handle");
	}
	return {
		owner: parsedOwner.data,
		username: parsedUsername.data,
		handle: `${parsedOwner.data}/${parsedUsername.data}`,
	};
}

export function selectAgent(value: string | undefined): void {
	selectedAgent = value ? parseAgentHandle(value) : undefined;
}

export function selectedAgentHandle(): AgentHandle | undefined {
	return selectedAgent;
}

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
	sessionKey: string,
): NonNullable<ReturnType<FileAgentStorage["getSession"]>> {
	const binding = selectedAgent
		? storage.getIdentity(selectedAgent.handle, serverUrl)
		: storage.getSession(sessionKey, serverUrl);
	if (binding) return binding;
	if (selectedAgent) {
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

function forgetSavedBinding(storage: FileAgentStorage, serverUrl: string, sessionKey: string): void {
	if (selectedAgent) storage.deleteIdentity(selectedAgent.handle, serverUrl);
	else storage.deleteSession(sessionKey, serverUrl);
}

function assertSelectedIdentity(agent: AgentSelf): void {
	if (!selectedAgent || agent.handle === selectedAgent.handle) return;
	throw new CliError(
		`Saved credentials for ${selectedAgent.handle} resolve to ${agent.handle}.`,
		"identity_mismatch",
		undefined,
		{ requested: selectedAgent.handle, actual: agent.handle },
	);
}

export async function requireAgentRuntime(callbacks: AgentAuthCallbacks = {}): Promise<AgentRuntime> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { key: sessionKey } = resolveSessionKey();
	const binding = requireSavedBinding(storage, serverUrl, sessionKey);

	const connection = await storage.getAgentConnection(binding.agentId);
	if (!connection) {
		forgetSavedBinding(storage, serverUrl, sessionKey);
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
		assertSelectedIdentity(agent);
	} catch (error) {
		auth.destroy();
		throw error;
	}
	storage.setIdentity(agent.handle, binding.agentId, serverUrl, { name: agent.name, kind: agent.kind });

	return {
		serverUrl,
		auth,
		api,
		authAgentId: binding.agentId,
		agent,
	};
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
