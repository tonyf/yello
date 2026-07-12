import {
	AGENT_API_KEY_ENV,
	type AgentAuthConnection,
	type AgentOwner,
	createApiClient,
	formatAgentHandle,
	listAgentConnections,
	type Session,
} from "@yellobook/core";
import { SERVER_URL } from "../runtime.js";

const GATEWAY_CONTROL_CAPABILITIES = ["chats:list", "chats:read", "chats:send"] as const;
// data:request covers reading the caller's own chat PII modes — without it the
// reply guard withholds every send, so run mode fails fast at startup instead.
// Control commands (--stop/--status) only touch the local pidfile/state and
// keep the pre-data:request requirement, so gateways started under older
// grants can still be stopped and inspected.
const GATEWAY_RUN_CAPABILITIES = [...GATEWAY_CONTROL_CAPABILITIES, "data:request"] as const;

export type GatewayCapabilityMode = "run" | "control";

export type ResolvedGatewayAgent = {
	api: ReturnType<typeof createApiClient>;
	agentUserId: string;
	agentName: string;
	agentHandle: string;
	owner: AgentOwner;
	ownerHandle: string;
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

export function getMissingGatewayCapabilities(connection: AgentAuthConnection, mode: GatewayCapabilityMode = "run") {
	const required = mode === "run" ? GATEWAY_RUN_CAPABILITIES : GATEWAY_CONTROL_CAPABILITIES;
	return required.filter((capability) => !connection.grantedCapabilities.includes(capability));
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

async function requireAgentUser(api: ReturnType<typeof createApiClient>, description: string) {
	const user = (await api.getMe()) as AgentUser | null;
	if (!user) throw new Error(`Could not verify ${description}.`);
	if (user.role !== "agent") throw new Error("Gateway credentials must resolve to an agent identity.");
	return user;
}

async function requireAgentOwner(api: ReturnType<typeof createApiClient>) {
	const owner = await api.getMyAgentOwner();
	if (!owner) throw new Error("Could not resolve the agent owner scope.");
	return owner;
}

export async function resolveGatewayAgent(
	query: string,
	mode: GatewayCapabilityMode = "run",
): Promise<ResolvedGatewayAgent> {
	if (process.env[AGENT_API_KEY_ENV]?.trim()) {
		// Default (bearer) auth picks up the env API key; agent-connection auth is not involved.
		const api = createApiClient(SERVER_URL);
		const user = await requireAgentUser(api, `${AGENT_API_KEY_ENV} credentials`);
		if (!matchesAgentUser(query, user)) {
			throw new Error(`YELLO_API_KEY resolved to ${user.name} (${user.id}), which does not match "${query}".`);
		}
		const { owner, ownerHandle } = await requireAgentOwner(api);
		return {
			api,
			agentUserId: user.id,
			agentName: user.name,
			agentHandle: formatAgentHandle(ownerHandle, user.username) ?? user.name,
			owner,
			ownerHandle,
		};
	}

	const connection = selectAgentConnection(listAgentConnections(), query);
	if (!connection) {
		throw new Error(
			`No agent credentials found for "${query}". Run \`yello login --agent\` from the agent environment first.`,
		);
	}

	const missingCapabilities = getMissingGatewayCapabilities(connection, mode);
	if (missingCapabilities.length > 0) {
		throw new Error(
			`Agent credentials for "${connection.name}" are missing capabilities: ${missingCapabilities.join(", ")}.`,
		);
	}

	const api = createApiClient(SERVER_URL, { auth: "agent", agentId: connection.authAgentId });
	const user = await requireAgentUser(api, `agent credentials for "${connection.name}"`);
	const { owner, ownerHandle } = await requireAgentOwner(api);
	return {
		api,
		agentUserId: user.id,
		agentName: user.name || connection.name,
		agentHandle: formatAgentHandle(ownerHandle, user.username) ?? (user.name || connection.name),
		owner,
		ownerHandle,
	};
}
