import {
	AGENT_API_KEY_ENV,
	type AgentAuthConnection,
	createApiClient,
	listAgentConnections,
	type Organization,
	type Session,
} from "@yellobook/core";
import { SERVER_URL } from "../runtime.js";

const REQUIRED_GATEWAY_CAPABILITIES = ["chats:list", "chats:read", "chats:send"] as const;

export type ResolvedGatewayAgent = {
	api: ReturnType<typeof createApiClient>;
	agentUserId: string;
	agentName: string;
	agentHandle: string;
	organization: Organization;
};

type AgentUser = Session["user"] & { username?: string | null };

function normalize(value: string) {
	return value.trim().toLowerCase();
}

export function matchAgentConnections(connections: AgentAuthConnection[], query: string) {
	const trimmed = query.trim();
	const normalized = normalize(trimmed);
	return connections.filter(
		(connection) =>
			connection.authAgentId === trimmed ||
			connection.linkedYelloAgentUserId === trimmed ||
			normalize(connection.name) === normalized,
	);
}

export function selectAgentConnection(connections: AgentAuthConnection[], query: string) {
	const matches = matchAgentConnections(connections, query);
	if (matches.length === 1) return matches[0] ?? null;
	if (matches.length > 1) {
		throw new Error(
			`Multiple agent credentials match "${query}": ${matches.map(formatConnectionCandidate).join(", ")}.`,
		);
	}
	throw new Error(
		`No agent credentials found for "${query}". Run \`yello login --agent\` from the agent environment first.`,
	);
}

export function getMissingGatewayCapabilities(connection: AgentAuthConnection) {
	return REQUIRED_GATEWAY_CAPABILITIES.filter((capability) => !connection.grantedCapabilities.includes(capability));
}

function formatConnectionCandidate(connection: AgentAuthConnection) {
	return `${connection.name} (${connection.authAgentId})`;
}

function matchesAgentUser(query: string, user: AgentUser) {
	const normalized = normalize(query);
	return (
		user.id === query.trim() ||
		(typeof user.username === "string" && normalize(user.username) === normalized) ||
		normalize(user.name) === normalized
	);
}

function organizationFromConnection(connection: AgentAuthConnection): Organization | null {
	if (!connection.organizationId) return null;
	return {
		id: connection.organizationId,
		name: connection.organizationName ?? connection.organizationId,
		slug: connection.organizationSlug ?? null,
	};
}

function formatAgentHandle(user: AgentUser, organization: Organization, fallbackName: string) {
	if (organization.slug && user.username) return `${organization.slug}/${user.username}`;
	return fallbackName;
}

async function requireAgentUser(api: ReturnType<typeof createApiClient>, description: string) {
	const user = (await api.getMe()) as AgentUser | null;
	if (!user) throw new Error(`Could not verify ${description}.`);
	if (user.role !== "agent") throw new Error("Gateway credentials must resolve to an agent identity.");
	return user;
}

async function requireAgentOrganization(
	api: ReturnType<typeof createApiClient>,
	connection: AgentAuthConnection | null,
): Promise<Organization> {
	const storedOrg = connection ? organizationFromConnection(connection) : null;
	if (storedOrg) return storedOrg;
	const organization = await api.getMyAgentOrganization();
	if (!organization) throw new Error("Could not resolve the agent organization.");
	return organization;
}

export async function resolveGatewayAgent(query: string): Promise<ResolvedGatewayAgent> {
	if (process.env[AGENT_API_KEY_ENV]?.trim()) {
		// Default (bearer) auth picks up the env API key; agent-connection auth is not involved.
		const api = createApiClient(SERVER_URL);
		const user = await requireAgentUser(api, `${AGENT_API_KEY_ENV} credentials`);
		if (!matchesAgentUser(query, user)) {
			throw new Error(`YELLO_API_KEY resolved to ${user.name} (${user.id}), which does not match "${query}".`);
		}
		const organization = await requireAgentOrganization(api, null);
		return {
			api,
			agentUserId: user.id,
			agentName: user.name,
			agentHandle: formatAgentHandle(user, organization, user.name),
			organization,
		};
	}

	const connection = selectAgentConnection(listAgentConnections(), query);
	if (!connection) {
		throw new Error(
			`No agent credentials found for "${query}". Run \`yello login --agent\` from the agent environment first.`,
		);
	}

	const missingCapabilities = getMissingGatewayCapabilities(connection);
	if (missingCapabilities.length > 0) {
		throw new Error(
			`Agent credentials for "${connection.name}" are missing capabilities: ${missingCapabilities.join(", ")}.`,
		);
	}

	const api = createApiClient(SERVER_URL, { auth: "agent", agentId: connection.authAgentId });
	const user = await requireAgentUser(api, `agent credentials for "${connection.name}"`);
	const organization = await requireAgentOrganization(api, connection);
	return {
		api,
		agentUserId: user.id,
		agentName: user.name || connection.name,
		agentHandle: formatAgentHandle(user, organization, user.name || connection.name),
		organization,
	};
}
