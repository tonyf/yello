import { execFile } from "node:child_process";
import { platform } from "node:os";
import { AgentAuthClient, type AgentStatus, type ApprovalInfo, detectHostName, detectTool } from "@auth/agent";
import { invocationAgentSession } from "@/lib/agent-session";
import {
	type AgentSessionSource,
	FileAgentStorage,
	hasLegacyCredentials,
	resolveSessionKey,
} from "@/lib/agent-storage";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { type Capability, DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { CliError } from "@/lib/json-output";
import { normalizeServerUrl } from "@/lib/server-url";

const DEFAULT_SERVER_URL = "https://yello.sh";
const AGENT_AUTH_REQUEST_TIMEOUT_MS = 10_000;

/** Resolve lazily so configuration failures use the CLI's structured error path. */
export function getServerUrl(): string {
	return normalizeServerUrl(process.env.YELLO_SERVER_URL ?? DEFAULT_SERVER_URL);
}

export const WORKFLOW_CAPABILITIES: readonly Capability[] = DEFAULT_AGENT_CAPABILITIES;

/** Keep the deadline active for both fetch and subsequent response-body reads. */
export function withAgentAuthRequestTimeout(
	fetchFn: typeof globalThis.fetch,
	timeoutMs = AGENT_AUTH_REQUEST_TIMEOUT_MS,
): typeof globalThis.fetch {
	const fetchWithTimeout = (input: RequestInfo | URL, init?: RequestInit) => {
		const requestSignal = input instanceof Request ? input.signal : undefined;
		const signals = [requestSignal, init?.signal, AbortSignal.timeout(timeoutMs)].filter(
			(signal): signal is AbortSignal => signal != null,
		);
		return fetchFn(input, { ...init, signal: AbortSignal.any(signals) });
	};
	return Object.assign(fetchWithTimeout, { preconnect: fetchFn.preconnect });
}

export type AgentRuntime = {
	serverUrl: string;
	auth: AgentAuthClient;
	api: YelloApi;
	authAgentId: string;
	agent: AgentSelf;
	sessionSource: AgentSessionSource;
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

export async function requireAgentRuntime(callbacks: AgentAuthCallbacks = {}): Promise<AgentRuntime> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { key: sessionKey, source: sessionSource } = resolveSessionKey(invocationAgentSession());
	const binding = storage.getSession(sessionKey, serverUrl);
	if (!binding) {
		if (hasLegacyCredentials()) {
			throw new CliError(
				"Legacy Yello credentials are not used by CLI 0.2. Run `yello login --agent` with this same session selector.",
				"legacy_credentials",
			);
		}
		throw new CliError(
			"Not authorized as an agent. Run `yello login --agent` with this same session selector.",
			"not_authenticated",
		);
	}

	const connection = await storage.getAgentConnection(binding.agentId);
	if (!connection) {
		storage.deleteSession(sessionKey, serverUrl);
		throw new CliError(
			"Saved agent credentials are unavailable. Run `yello login --agent` again with this same session selector.",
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
				"Agent authorization expired or was revoked. Run `yello login --agent` again with this same session selector.",
				"auth_expired",
				error.status,
			);
		}
		throw error;
	}

	return {
		serverUrl,
		auth,
		api,
		authAgentId: binding.agentId,
		agent,
		sessionSource,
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

export function runtimeMeta(runtime: Pick<AgentRuntime, "agent" | "serverUrl" | "sessionSource">) {
	return {
		serverUrl: runtime.serverUrl,
		agentId: runtime.agent.id,
		session: { source: runtime.sessionSource },
	};
}

export function cleanHandle(value: string): string {
	const handle = value.trim().replace(/^@/, "");
	if (!handle || handle.startsWith("/") || handle.endsWith("/") || handle.split("/").length > 2) {
		throw new CliError("Use @person or owner/agent.", "invalid_handle");
	}
	return handle;
}

export function requireAgentHandle(value: string): { owner: string; username: string } {
	const handle = cleanHandle(value);
	const [owner, username, extra] = handle.split("/");
	if (!owner || !username || extra !== undefined) {
		throw new CliError("Use an agent handle in the form owner/agent.", "invalid_agent_handle");
	}
	return { owner, username };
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
