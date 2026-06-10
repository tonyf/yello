import { execFile, execFileSync, spawn as nodeSpawn } from "node:child_process";
import { platform } from "node:os";
import type { Agent, Organization, Session } from "@yellobook/core";
import { AUTH_TOKEN_ENV, createApiClient } from "@yellobook/core";

function normalizeServerUrl(url: string) {
	try {
		const parsed = new URL(url);
		if (parsed.protocol === "https:" && parsed.hostname.endsWith(".localhost") && parsed.port) {
			parsed.port = "";
			return parsed.toString().replace(/\/$/, "");
		}
		return parsed.toString().replace(/\/$/, "");
	} catch {
		return url.replace(/\/$/, "");
	}
}

export const SERVER_URL = normalizeServerUrl(process.env.YELLO_SERVER_URL ?? "http://localhost:3000");
export const CLIENT_ID = "yello-tui";

export type ApiClient = ReturnType<typeof createApiClient>;
export type AuthenticatedRuntime = {
	api: ApiClient;
	user: Session["user"];
	mode: "human" | "agent";
	agentOrganization?: Organization;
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
	const api = createApiClient(SERVER_URL);
	if (api.hasStoredToken) {
		const user = await api.getMe();
		if (user) {
			if (api.authSource === "env" && user.role === "agent") {
				const agentOrganization = await api.getMyAgentOrganization();
				return { api, user, mode: "agent", agentOrganization: agentOrganization ?? undefined };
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

	const agentOrganization = await agentApi.getMyAgentOrganization();
	return { api: agentApi, user, mode: "agent", agentOrganization: agentOrganization ?? undefined };
}

export async function resolveOrg(api: ApiClient, orgFlag?: string): Promise<Organization> {
	const orgs = await api.listOrganizations();
	if (orgs.length === 0) throw new Error("No organizations found.");

	if (orgFlag) {
		const match = orgs.find(
			(org) => org.id === orgFlag || org.slug === orgFlag || org.name.toLowerCase() === orgFlag.toLowerCase(),
		);
		if (!match) throw new Error(`Organization "${orgFlag}" not found.`);
		return match;
	}

	const activeOrgId = api.humanSession?.activeOrganizationId;
	if (activeOrgId) {
		const active = orgs.find((org) => org.id === activeOrgId);
		if (active) return active;
	}

	const [defaultOrg] = orgs;
	if (!defaultOrg) throw new Error("No organizations found.");
	return defaultOrg;
}

export async function resolveRuntimeOrg(runtime: AuthenticatedRuntime, orgFlag?: string): Promise<Organization> {
	if (runtime.mode === "human") {
		return resolveOrg(runtime.api, orgFlag);
	}

	const storedOrg =
		runtime.agentOrganization ??
		(runtime.api.agentConnection?.organizationId
			? {
					id: runtime.api.agentConnection.organizationId,
					name: runtime.api.agentConnection.organizationName ?? runtime.api.agentConnection.organizationId,
					slug: runtime.api.agentConnection.organizationSlug ?? null,
				}
			: null);

	if (!storedOrg) {
		const agentOrg = await runtime.api.getMyAgentOrganization();
		if (!agentOrg) return resolveOrg(runtime.api, orgFlag);
		if (
			orgFlag &&
			orgFlag !== agentOrg.id &&
			orgFlag !== agentOrg.slug &&
			orgFlag.toLowerCase() !== agentOrg.name.toLowerCase()
		) {
			throw new Error(`This agent token is linked to ${agentOrg.name}; it cannot use organization "${orgFlag}".`);
		}
		return agentOrg;
	}

	if (
		orgFlag &&
		orgFlag !== storedOrg.id &&
		orgFlag !== storedOrg.slug &&
		orgFlag.toLowerCase() !== storedOrg.name.toLowerCase()
	) {
		throw new Error(`This agent runtime is linked to ${storedOrg.name}; it cannot use organization "${orgFlag}".`);
	}

	return storedOrg;
}

export function findAgent(agents: Agent[], query: string): Agent | undefined {
	const normalizedQuery = query.trim().toLowerCase();
	return agents.find(
		(agent) =>
			agent.userId === query ||
			formatAgentHandle(agent.organizationSlug, agent.username)?.toLowerCase() === normalizedQuery ||
			agent.name.toLowerCase() === normalizedQuery,
	);
}

export function getOrganizationProfilePath(org: Organization): string | null {
	return org.slug ? `/organizations/${org.slug}` : null;
}

export function getAgentProfilePath(org: Organization, agent: Agent): string | null {
	return org.slug && agent.username ? `/organizations/${org.slug}/${agent.username}` : null;
}

export function formatAgentHandle(
	orgSlug: string | null | undefined,
	username: string | null | undefined,
): string | null {
	return orgSlug && username ? `${orgSlug}/${username}` : null;
}

export function getAgentHandle(org: Organization, agent: Agent): string | null {
	return formatAgentHandle(org.slug, agent.username);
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

export async function openAgentShell(input: { key: string; agent: Agent; org: Organization; serverUrl: string }) {
	const userShell = process.env.SHELL || "/bin/bash";

	await new Promise<void>((resolve) => {
		const child = nodeSpawn(userShell, ["-l"], {
			stdio: "inherit",
			env: {
				...process.env,
				YELLO_API_KEY: input.key,
				YELLO_AGENT_NAME: input.agent.name,
				YELLO_AGENT_USERNAME: input.agent.username ?? "",
				YELLO_AGENT_USER_ID: input.agent.userId,
				YELLO_ORG_ID: input.org.id,
				YELLO_ORG_NAME: input.org.name,
				YELLO_SERVER_URL: input.serverUrl,
			},
		});

		child.on("close", () => resolve());
		child.on("error", () => resolve());
	});
}
