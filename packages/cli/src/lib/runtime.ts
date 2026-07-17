import { execFile, execFileSync, spawn as nodeSpawn } from "node:child_process";
import { platform } from "node:os";
import type { Agent, AgentOwner, OwnerScopeAgent, Session, UserScope } from "@yellobook/core";
import { AUTH_TOKEN_ENV, createApiClient, formatAgentHandle } from "@yellobook/core";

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

export const DEFAULT_SERVER_URL = "https://app.yellobook.com";

export const SERVER_URL = normalizeServerUrl(process.env.YELLO_SERVER_URL ?? DEFAULT_SERVER_URL);
export const CLIENT_ID = "yello-tui";

export type ApiClient = ReturnType<typeof createApiClient>;
export type AuthenticatedRuntime = {
	api: ApiClient;
	user: Session["user"];
	mode: "human" | "agent";
	agentOwner?: { owner: AgentOwner; ownerHandle: string };
};

export type DirectMutationRuntime =
	| { api: ApiClient; mode: "agent" }
	| { api: ApiClient; mode: "human"; runtime: AuthenticatedRuntime & { mode: "human" } };

export type DirectMutationRuntimeOptions = {
	/** An explicit --as selection means the caller intends to use the saved human session. */
	preferHuman?: boolean;
};

export type OwnerScope =
	| { type: "personal" }
	| { type: "organization"; id: string; slug: string; name: string; logo?: string | null; role?: string };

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
	const api = createApiClient(SERVER_URL);
	if (api.hasStoredToken) {
		const user = await api.getMe();
		if (user) {
			if (api.authSource === "env" && user.role === "agent") {
				const agentOwner = await api.getMyAgentOwner();
				return { api, user, mode: "agent", agentOwner: agentOwner ?? undefined };
			}
			if (user.role === "agent") {
				api.clearSession();
				throw new Error("File-backed CLI login cannot act as an agent. Run `yello login --agent` instead.");
			}
			return { api, user, mode: "human" };
		}
		api.clearSession();
	}

	const agentRuntime = await resolveAgentRuntime();
	if (agentRuntime) return agentRuntime;

	throw new Error(`Not authorized. Run \`yello login\` for user auth or set ${AUTH_TOKEN_ENV} for agent auth.`);
}

/**
 * Resolve credentials for an ID/handle-addressed mutation without requiring an
 * agent credential to also carry profile:read. Human sessions still hydrate
 * their identity because owner-scoped acting-agent selection depends on it.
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

	const defaultApi = createApiClient(SERVER_URL);
	if (defaultApi.authSource === "env") {
		return { api: defaultApi, mode: "agent" };
	}

	const agentApi = createApiClient(SERVER_URL, { auth: "agent" });
	if (agentApi.hasStoredAgentConnection) return { api: agentApi, mode: "agent" };

	if (defaultApi.humanSession) {
		return { api: defaultApi, mode: "human", runtime: await hydrateDirectHumanRuntime(defaultApi) };
	}

	throw new Error(`Not authorized. Run \`yello login\` for user auth or set ${AUTH_TOKEN_ENV} for agent auth.`);
}

async function hydrateDirectHumanRuntime(api: ApiClient): Promise<AuthenticatedRuntime & { mode: "human" }> {
	const user = await api.getMe();
	if (!user) {
		api.clearSession();
		throw new Error("Authorization expired. Run `yello login` again.");
	}
	if (user.role === "agent") {
		api.clearSession();
		throw new Error("File-backed CLI login cannot act as an agent. Run `yello login --agent` instead.");
	}
	return { api, user, mode: "human" };
}

/**
 * Return the agent identity already carried by a direct credential, without a
 * profile:read request. Stored runtimes carry the linked user ID; API-key
 * processes launched by Yello carry YELLO_AGENT_USER_ID.
 */
export function directMutationAgentUserId(runtime: Extract<DirectMutationRuntime, { mode: "agent" }>): string | null {
	if (runtime.api.authSource === "env") {
		return process.env.YELLO_AGENT_USER_ID?.trim() || runtime.api.agentConnection?.linkedYelloAgentUserId || null;
	}
	return runtime.api.agentConnection?.linkedYelloAgentUserId || null;
}

export async function requireAgentRuntime(): Promise<AuthenticatedRuntime & { mode: "agent" }> {
	const runtime = await resolveAgentRuntime();
	if (!runtime) {
		throw new Error("This command must run as an agent. Run `yello login --agent` from the agent environment.");
	}
	return runtime;
}

export async function requireHumanRuntime(): Promise<AuthenticatedRuntime & { mode: "human" }> {
	const runtime = await requireAuthenticatedRuntime();
	if (runtime.mode !== "human") {
		throw new Error(`This command must run as a human user. Unset ${AUTH_TOKEN_ENV} or clear agent login first.`);
	}
	return runtime as AuthenticatedRuntime & { mode: "human" };
}

async function resolveAgentRuntime(): Promise<(AuthenticatedRuntime & { mode: "agent" }) | null> {
	const agentApi = createApiClient(SERVER_URL, { auth: "agent" });
	if (!agentApi.hasStoredAgentConnection && agentApi.authSource !== "env") {
		return null;
	}

	const user = await agentApi.getMe();
	if (!user) {
		if (agentApi.hasStoredAgentConnection) agentApi.clearAgentSession();
		return null;
	}
	if (user.role !== "agent") {
		throw new Error("Agent commands require credentials for an agent identity.");
	}

	const agentOwner = await agentApi.getMyAgentOwner();
	return { api: agentApi, user, mode: "agent", agentOwner: agentOwner ?? undefined };
}

export function userScopeToOwnerScope(scope: UserScope): OwnerScope {
	if (scope.type === "personal") return { type: "personal" };
	return {
		type: "organization",
		id: scope.id,
		slug: scope.slug,
		name: scope.name,
		logo: scope.logo,
		role: scope.role,
	};
}

export async function resolveOwnerScope(runtime: AuthenticatedRuntime): Promise<OwnerScope> {
	if (runtime.mode === "human") {
		return { type: "personal" };
	}

	const owner = runtime.agentOwner ?? (await runtime.api.getMyAgentOwner());
	if (owner?.owner.type === "organization") {
		return {
			type: "organization",
			id: owner.owner.organizationId,
			slug: owner.owner.slug,
			name: owner.owner.name,
			logo: owner.owner.logo,
		};
	}

	const connection = runtime.api.agentConnection;
	if (connection?.ownerType === "organization" && connection.ownerHandle) {
		return {
			type: "organization",
			id: connection.ownerHandle,
			slug: connection.ownerHandle,
			name: connection.ownerName ?? connection.ownerHandle,
		};
	}

	return { type: "personal" };
}

export function findAgent<T extends Agent | OwnerScopeAgent>(agents: T[], query: string): T | undefined {
	const normalizedQuery = query.trim().toLowerCase();
	return agents.find(
		(agent) =>
			agent.userId === query ||
			getAgentHandle(agent)?.toLowerCase() === normalizedQuery ||
			agent.name.toLowerCase() === normalizedQuery,
	);
}

export function resolveManagedActingAgentUserId(
	runtime: AuthenticatedRuntime,
	agents: Array<Agent | OwnerScopeAgent>,
	requested?: string,
	peerAgentUserId?: string,
) {
	if (runtime.mode === "agent") {
		if (requested && requested !== runtime.user.id) {
			throw new Error("Agent authentication is already scoped to itself; remove --as.");
		}
		return runtime.user.id;
	}

	const manageable = agents.filter((agent) => agent.canManage !== false && agent.userId !== peerAgentUserId);
	if (requested) {
		const selected = findAgent(manageable, requested);
		if (!selected) throw new Error(`Managed acting agent "${requested}" not found.`);
		return selected.userId;
	}
	if (manageable.length === 1) return manageable[0]?.userId as string;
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

export async function openAgentShell(input: { key: string; agent: Agent; ownerScope: OwnerScope; serverUrl: string }) {
	const userShell = process.env.SHELL || "/bin/bash";
	const orgScope = input.ownerScope.type === "organization" ? input.ownerScope : null;

	await new Promise<void>((resolve) => {
		const child = nodeSpawn(userShell, ["-l"], {
			stdio: "inherit",
			env: {
				...process.env,
				YELLO_API_KEY: input.key,
				YELLO_AGENT_NAME: input.agent.name,
				YELLO_AGENT_USERNAME: input.agent.username ?? "",
				YELLO_AGENT_USER_ID: input.agent.userId,
				YELLO_OWNER_HANDLE: input.agent.ownerHandle ?? "",
				YELLO_OWNER_TYPE: input.agent.owner?.type ?? "",
				YELLO_ORG_ID: orgScope?.id ?? "",
				YELLO_ORG_NAME: orgScope?.name ?? "",
				YELLO_SERVER_URL: input.serverUrl,
			},
		});

		child.on("close", () => resolve());
		child.on("error", () => resolve());
	});
}
