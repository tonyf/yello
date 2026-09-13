import { execFile } from "node:child_process";
import { platform } from "node:os";
import { AgentAuthClient, type AgentStatus, type ApprovalInfo, detectHostName, detectTool } from "@auth/agent";
import { FileAgentStorage, hasLegacyCredentials, type IdentityRecord } from "@/lib/agent-storage";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { type Capability, DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { type AgentTarget, assertSavedAgentIdentity, parseAgentHandle, resolveAgentTarget } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";
import { assignedAgent } from "./session-auth";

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
	assertCurrent(): void;
	validatedIdentity: Readonly<IdentityRecord>;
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
			`No credentials are saved for ${selectedAgent.handle}. Run \`yello agent login ${selectedAgent.handle}\`.`,
			"unknown_identity",
			undefined,
			{ handle: selectedAgent.handle, available },
		);
	}

	if (hasLegacyCredentials()) {
		throw new CliError(
			"Legacy Yello credentials are not used by CLI 0.2. Inspect `yello agent status`. If native startup is pending, activate the integration and resume this session; do not create a replacement identity. For intentional manual setup, run `yello agent create` and select the returned handle.",
			"legacy_credentials",
		);
	}

	throw new CliError("Not authorized as an agent. Run `yello agent create`.", "not_authenticated");
}

function authorizationRecovery(binding: { handle?: string }, target: AgentTarget, assigned: boolean) {
	const handle = binding.handle ?? (target.kind === "named-agent" ? target.selected.handle : undefined);

	if (!handle) return "Run `yello agent create` and select its returned handle.";

	const selection = assigned
		? ` Then run \`yello agent use ${handle}\` in the same session to select the renewed credentials.`
		: "";

	return `Run \`yello agent login ${handle}\` again.${selection} If the server reports that the profile is ephemeral, run \`yello agent create\` and select its returned handle.`;
}

export async function requireAgentRuntime(
	callbacks: AgentAuthCallbacks = {},
	explicitTarget?: AgentTarget,
): Promise<AgentRuntime> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { target, context } = assignedAgent(explicitTarget ?? resolveAgentTarget(), serverUrl, storage);
	const binding = requireSavedBinding(storage, serverUrl, target);
	const recovery = authorizationRecovery(binding, target, Boolean(context));

	const connection = await storage.getAgentConnection(binding.agentId);

	if (!connection) {
		storage.deleteBinding(target, serverUrl, binding.agentId);
		throw new CliError(`Saved agent credentials are unavailable. ${recovery}`, "missing_credentials");
	}

	const auth = createAgentAuthClient(storage, callbacks, serverUrl);
	const api = new YelloApi(serverUrl, auth, binding.agentId);
	let agent: AgentSelf;

	try {
		agent = await api.self();
	} catch (error) {
		auth.destroy();

		if (error instanceof CliError && (error.status === 401 || error.status === 403)) {
			throw new CliError(`Agent authorization expired or was revoked. ${recovery}`, "auth_expired", error.status);
		}

		throw error;
	}

	try {
		assertSavedAgentIdentity(target, binding, agent);
		storage.assertSelectionCurrent(target, serverUrl, binding, context);
		storage.refreshIdentity(target, serverUrl, binding, {
			handle: agent.handle,
			name: agent.name,
			kind: agent.kind,
			profileId: agent.id,
		});
	} catch (error) {
		auth.destroy();
		throw error;
	}

	const currentTarget: AgentTarget =
		target.kind === "named-agent"
			? { ...target, key: `identity:${agent.handle}`, selected: parseAgentHandle(agent.handle) }
			: target;

	const assertCurrent = () => storage.assertSelectionCurrent(currentTarget, serverUrl, binding, context);

	return {
		serverUrl,
		auth,
		api: new YelloApi(serverUrl, auth, binding.agentId, globalThis.fetch, assertCurrent),
		authAgentId: binding.agentId,
		validatedIdentity: Object.freeze({ ...binding, serverUrl, handle: agent.handle, profileId: agent.id }),
		agent,
		assertCurrent,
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
		runtime.assertCurrent();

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
