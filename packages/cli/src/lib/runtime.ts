import { execFile, spawn as nodeSpawn } from "node:child_process";
import { platform } from "node:os";
import type { Agent, createApiClient, Organization } from "@yellobook/core";

export const SERVER_URL = process.env.YELLO_SERVER_URL ?? "http://localhost:3000";
export const CLIENT_ID = "yello-tui";

export type ApiClient = ReturnType<typeof createApiClient>;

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
