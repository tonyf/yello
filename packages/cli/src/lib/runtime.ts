import { execFile, execFileSync } from "node:child_process";
import { platform } from "node:os";
import type { Agent, AgentOwner, OwnerScopeAgent, Session } from "@yellobook/core";
import { createApiClient, formatAgentHandle } from "@yellobook/core";

export { formatAgentHandle } from "@yellobook/core";

function normalizeServerUrl(url: string) {
	// Use the URL exactly as given (trailing slash trimmed). Do not rewrite ports:
	// the Portless proxy may run on 443 (sudo) or a custom port like 1355.
	try {
		return new URL(url).toString().replace(/\/$/, "");
	} catch {
		return url.replace(/\/$/, "");
	}
}

export const DEFAULT_SERVER_URL = "https://yello.sh";

export const SERVER_URL = normalizeServerUrl(process.env.YELLO_SERVER_URL ?? DEFAULT_SERVER_URL);
export const CLIENT_ID = "yello-tui";

export type ApiClient = ReturnType<typeof createApiClient>;
export type HumanRuntime = {
	api: ApiClient;
	user: Session["user"];
	activeOrganizationId: string | null;
	mode: "human";
};
export type AgentRuntime = {
	api: ApiClient;
	agent: {
		id: string;
		name: string;
		username: string | null;
		kind: "persistent" | "ephemeral";
		grantedCapabilities: string[];
	};
	mode: "agent";
	agentOwner: { owner: AgentOwner; ownerHandle: string };
};
export type AuthenticatedRuntime = HumanRuntime | AgentRuntime;

export type DirectMutationRuntime =
	| { api: ApiClient; mode: "agent"; agentId: string }
	| { api: ApiClient; mode: "human"; runtime: AuthenticatedRuntime & { mode: "human" } };

export type DirectMutationRuntimeOptions = {
	/** An explicit --as selection means the caller intends to use the saved human session. */
	preferHuman?: boolean;
};

export async function requireSession(api: ApiClient) {
	if (!api.hasStoredToken) {
		throw new Error(`Not authorized. Run \`yello login\`.`);
	}
	const session = await api.getSession();
	if (!session) {
		api.clearSession();
		throw new Error("Authorization expired. Run `yello login` again.");
	}
	return session;
}

export async function requireAuthenticatedRuntime(): Promise<AuthenticatedRuntime> {
	const agentRuntime = await resolveAgentRuntime();
	if (agentRuntime) return agentRuntime;

	const api = createApiClient(SERVER_URL);
	if (api.hasStoredToken) {
		const session = await api.getSession();
		if (session) {
			return {
				api,
				user: session.user,
				activeOrganizationId: session.session.activeOrganizationId ?? null,
				mode: "human",
			};
		}
		api.clearSession();
	}

	throw new Error("Not authorized. Run `yello login` for human auth or `yello login --agent` for Agent Auth.");
}

/**
 * Resolve credentials for an ID/handle-addressed mutation. Human sessions
 * hydrate their identity from the auth session because owner-scoped
 * acting-agent selection depends on it; agent credentials carry their own.
 */
export async function requireDirectMutationRuntime(
	options: DirectMutationRuntimeOptions = {},
): Promise<DirectMutationRuntime> {
	if (options.preferHuman) {
		const humanApi = createApiClient(SERVER_URL, { auth: "human" });
		if (humanApi.humanSession) {
			return { api: humanApi, mode: "human", runtime: await hydrateDirectHumanRuntime(humanApi) };
		}
	}

	const agentApi = createApiClient(SERVER_URL, { auth: "agent" });
	if (agentApi.hasAgentCredentials) {
		if (!agentApi.usesAgentApiKey) {
			const agentId = agentApi.agentConnection?.linkedAgentId ?? agentApi.agentConnection?.authAgentId;
			if (agentId) return { api: agentApi, mode: "agent", agentId };
		} else {
			const current = await agentApi.refreshCurrentAgentRuntime();
			if (current) return { api: agentApi, mode: "agent", agentId: current.agentId };
		}
	}

	const defaultApi = createApiClient(SERVER_URL, { auth: "human" });
	if (defaultApi.humanSession) {
		return { api: defaultApi, mode: "human", runtime: await hydrateDirectHumanRuntime(defaultApi) };
	}

	throw new Error("Not authorized. Run `yello login` for human auth or `yello login --agent` for Agent Auth.");
}

async function hydrateDirectHumanRuntime(api: ApiClient): Promise<AuthenticatedRuntime & { mode: "human" }> {
	const session = await api.getSession();
	if (!session) {
		api.clearSession();
		throw new Error("Authorization expired. Run `yello login` again.");
	}
	return {
		api,
		user: session.user,
		activeOrganizationId: session.session.activeOrganizationId ?? null,
		mode: "human",
	};
}

/**
 * Return the agent identity already carried by a stored Agent Auth connection,
 * without a separate profile request.
 */
export function directMutationAgentId(runtime: Extract<DirectMutationRuntime, { mode: "agent" }>): string | null {
	return runtime.agentId;
}

export async function requireAgentRuntime(): Promise<AuthenticatedRuntime & { mode: "agent" }> {
	const runtime = await resolveAgentRuntime();
	if (!runtime) {
		throw new Error("This command must run as an agent. Run `yello login --agent` from the agent environment.");
	}
	return runtime;
}

export async function requireHumanRuntime(): Promise<AuthenticatedRuntime & { mode: "human" }> {
	const api = createApiClient(SERVER_URL, { auth: "human" });
	return hydrateDirectHumanRuntime(api);
}

async function resolveAgentRuntime(agentId?: string): Promise<(AuthenticatedRuntime & { mode: "agent" }) | null> {
	const agentApi = createApiClient(SERVER_URL, { auth: "agent", agentId });
	if (!agentApi.hasAgentCredentials) return null;
	const current = await agentApi.refreshCurrentAgentRuntime();
	if (!current) {
		if (!agentApi.usesAgentApiKey) agentApi.clearAgentSession();
		return null;
	}
	return {
		api: agentApi,
		agent: {
			id: current.agentId,
			name: current.agentName,
			username: current.agentUsername,
			kind: current.kind,
			grantedCapabilities: current.grantedCapabilities,
		},
		mode: "agent",
		agentOwner: { owner: current.owner, ownerHandle: current.ownerHandle },
	};
}

export function findAgent<T extends Agent | OwnerScopeAgent>(agents: T[], query: string): T | undefined {
	const normalizedQuery = query.trim().toLowerCase();
	return agents.find(
		(agent) =>
			agent.agentId === query ||
			getAgentHandle(agent)?.toLowerCase() === normalizedQuery ||
			agent.name.toLowerCase() === normalizedQuery,
	);
}

export function resolveManagedActingAgentId(
	runtime: AuthenticatedRuntime,
	agents: Array<Agent | OwnerScopeAgent>,
	requested?: string,
	peerAgentId?: string,
) {
	if (runtime.mode === "agent") {
		if (requested && requested !== runtime.agent.id) {
			throw new Error("Agent authentication is already scoped to itself; remove --as.");
		}
		return runtime.agent.id;
	}

	const manageable = agents.filter((agent) => agent.canManage !== false && agent.agentId !== peerAgentId);
	if (requested) {
		const selected = findAgent(manageable, requested);
		if (!selected) throw new Error(`Managed acting agent "${requested}" not found.`);
		return selected.agentId;
	}
	if (manageable.length === 1) return manageable[0]?.agentId as string;
	if (manageable.length === 0) {
		throw new Error("No managed agent is available to act as the chat participant.");
	}
	throw new Error("More than one managed agent is available; pass --as <agent-handle-or-id>.");
}

export function getProfilePath(handle: string | null | undefined): string | null {
	return handle ? `/u/${handle}` : null;
}

export function getAgentProfilePath(ownerHandle: string | null | undefined, username: string | null | undefined) {
	return ownerHandle && username ? `/u/${ownerHandle}/${username}` : null;
}

export function getAgentHandle(agent: Agent | OwnerScopeAgent): string | null {
	return formatAgentHandle(agent.ownerHandle ?? agent.owner?.handle, agent.username);
}

export function openUrl(url: string) {
	const os = platform();
	if (os === "darwin") {
		execFile("open", [url]);
		return;
	}
	if (os === "win32") {
		execFile("cmd", ["/c", "start", "", url]);
		return;
	}
	execFile("xdg-open", [url]);
}

export function findProjectRoot(cwd: string) {
	try {
		return execFileSync("git", ["rev-parse", "--show-toplevel"], {
			cwd,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return cwd;
	}
}
