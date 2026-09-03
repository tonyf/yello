import { execFile } from "node:child_process";
import { platform } from "node:os";
import { AgentAuthClient, type AgentStatus, type ApprovalInfo, detectHostName, detectTool } from "@auth/agent";
import { FileAgentStorage, type IdentityRecord } from "@/lib/agent-storage";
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

export type AgentHandle = {
	owner: string;
	username: string;
	/** `owner/username`, the form every command and prompt uses. */
	handle: string;
};

const HANDLE_PART = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Parse an `owner/agent` handle. The full form is required; a bare name is rejected. */
export function parseAgentHandle(value: string): AgentHandle {
	const [owner, username, ...rest] = value.trim().replace(/^@/, "").toLowerCase().split("/");
	if (!owner || !username || rest.length > 0 || !HANDLE_PART.test(owner) || !HANDLE_PART.test(username)) {
		throw new CliError("Use an agent handle in the form owner/agent.", "invalid_agent_handle");
	}
	return { owner, username, handle: `${owner}/${username}` };
}

let invocation: AgentHandle | undefined;

/** Record the `--as` value for this process before the command runs. */
export function setInvocationHandle(value: string | undefined): void {
	invocation = value === undefined ? undefined : parseAgentHandle(value);
}

export function invocationHandle(): AgentHandle | undefined {
	return invocation;
}

/** The command that authorizes a handle; valid whether or not credentials exist yet. */
export function loginHint(handle: string): string {
	return `yello --as ${handle} login`;
}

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
	identity: AgentHandle;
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

/** Error for a handle with no local credentials, listing the handles that do exist here. */
export function unknownIdentityError(storage: FileAgentStorage, handle: string, serverUrl: string): CliError {
	const available = storage.listIdentities(serverUrl).map((identity) => identity.handle);
	return new CliError(
		`No credentials for ${handle} at this server. Run \`${loginHint(handle)}\` for a persistent agent, or \`yello agent create\` for a new ephemeral one.`,
		"unknown_identity",
		undefined,
		{ handle, available },
	);
}

/** Resolve the invocation handle to saved credentials or fail with an actionable error. */
export function requireBoundIdentity(
	storage: FileAgentStorage,
	serverUrl: string,
): { identity: IdentityRecord; handle: AgentHandle } {
	const handle = invocationHandle();
	if (!handle) throw new CliError("Select an agent identity with --as <owner/agent>.", "identity_required");
	const identity = storage.getIdentity(handle.handle, serverUrl);
	if (!identity) throw unknownIdentityError(storage, handle.handle, serverUrl);
	return { identity, handle };
}

export async function requireAgentRuntime(callbacks: AgentAuthCallbacks = {}): Promise<AgentRuntime> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { identity, handle } = requireBoundIdentity(storage, serverUrl);

	const connection = await storage.getAgentConnection(identity.agentId);
	if (!connection) {
		storage.deleteIdentity(handle.handle, serverUrl);
		throw new CliError(
			`Saved credentials for ${handle.handle} are unavailable. Run \`${loginHint(handle.handle)}\` again.`,
			"missing_credentials",
		);
	}

	const auth = createAgentAuthClient(storage, callbacks, serverUrl);
	const api = new YelloApi(serverUrl, auth, identity.agentId);
	let agent: AgentSelf;
	try {
		agent = await api.self();
	} catch (error) {
		auth.destroy();
		if (error instanceof CliError && (error.status === 401 || error.status === 403)) {
			throw new CliError(
				`Authorization for ${handle.handle} expired or was revoked. Run \`${loginHint(handle.handle)}\` again.`,
				"auth_expired",
				error.status,
			);
		}
		throw error;
	}
	if (agent.handle !== handle.handle) {
		if (identity.profileId === agent.id) {
			try {
				storage.moveIdentity(handle.handle, agent.handle, serverUrl, agent.id);
			} catch (error) {
				auth.destroy();
				throw error;
			}
			return {
				serverUrl,
				auth,
				api,
				authAgentId: identity.agentId,
				agent,
				identity: parseAgentHandle(agent.handle),
			};
		}
		auth.destroy();
		throw new CliError(
			`Saved credentials for ${handle.handle} resolve to a different agent, ${agent.handle}.`,
			"identity_mismatch",
			undefined,
			{ requested: handle.handle, actual: agent.handle },
		);
	}

	return { serverUrl, auth, api, authAgentId: identity.agentId, agent, identity: handle };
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
	return { serverUrl: runtime.serverUrl, agent: { id: runtime.agent.id, handle: runtime.agent.handle } };
}

export function cleanHandle(value: string): string {
	const handle = value.trim().replace(/^@/, "");
	if (!handle || handle.startsWith("/") || handle.endsWith("/") || handle.split("/").length > 2) {
		throw new CliError("Use @person or owner/agent.", "invalid_handle");
	}
	return handle;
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
