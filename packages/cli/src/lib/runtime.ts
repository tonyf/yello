import { execFile, spawn as nodeSpawn } from "node:child_process";
import { platform } from "node:os";
import type { Agent, Organization, Session } from "@yellobook/core";
import { createApiClient, loadAgentConnection } from "@yellobook/core";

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
		throw new Error("Not logged in. Run `yello login` first.");
	}
	const session = await api.getSession();
	if (!session) {
		api.clearSession();
		throw new Error("Session expired. Run `yello login` again.");
	}
	return session;
}

export async function requireAuthenticatedRuntime(): Promise<AuthenticatedRuntime> {
	const humanApi = createApiClient(SERVER_URL);
	if (humanApi.hasStoredToken) {
		const session = await humanApi.getSession();
		if (session) {
			return { api: humanApi, user: session.user, mode: "human" };
		}
		humanApi.clearSession();
	}

	if (loadAgentConnection()) {
		const agentApi = createApiClient(SERVER_URL, { auth: "agent" });
		const me = await agentApi.getMe();
		if (me) {
			const runtime = await agentApi.getCurrentAgentRuntime();
			if (runtime) {
				const connection = agentApi.agentConnection;
				if (connection) {
					agentApi.setAgentConnection({
						...connection,
						grantedCapabilities: runtime.grantedCapabilities,
						linkedYelloAgentUserId: runtime.yelloAgentUserId,
						yelloAgentMemberId: runtime.yelloAgentMemberId,
						organizationId: runtime.organization.id,
						organizationName: runtime.organization.name,
						organizationSlug: runtime.organization.slug,
						runtimeLinkId: runtime.runtimeLinkId,
						updatedAt: new Date().toISOString(),
					});
				}
			}
			return { api: agentApi, user: me, mode: "agent", agentOrganization: runtime?.organization };
		}
		agentApi.clearAgentSession();
	}

	throw new Error("Not logged in. Run `yello login` for human auth or `yello agent login` for agent auth.");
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
		if (!orgFlag) {
			throw new Error(
				"Agent runtime organization is unknown. Run `yello agent whoami` or pass --org <organization-id>.",
			);
		}
		return { id: orgFlag, name: orgFlag, slug: null };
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
	return agents.find(
		(agent) =>
			agent.userId === query ||
			agent.username === query ||
			agent.username === query.replace(/^@/, "") ||
			agent.name.toLowerCase() === query.toLowerCase(),
	);
}

export function getOrganizationProfilePath(org: Organization): string | null {
	return org.slug ? `/organizations/${org.slug}` : null;
}

export function getAgentProfilePath(org: Organization, agent: Agent): string | null {
	return org.slug && agent.username ? `/organizations/${org.slug}/${agent.username}` : null;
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
