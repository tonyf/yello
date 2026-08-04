import {
	type AgentAuthConnection,
	type AgentOwner,
	createApiClient,
	formatAgentHandle,
	listAgentConnections,
} from "@yellobook/core";
import { SERVER_URL } from "../runtime.js";

const GATEWAY_CONTROL_CAPABILITIES = ["chats:list"] as const;
// data:request covers reading the caller's own chat PII modes — without it the
// reply guard withholds every send, so run mode fails fast at startup instead.
// Control commands (--stop/--status) only touch the local pidfile/state and
// keep the pre-data:request requirement, so gateways started under older
// grants can still be stopped and inspected.
const GATEWAY_RUN_CAPABILITIES = [...GATEWAY_CONTROL_CAPABILITIES, "data:request"] as const;

export type GatewayCapabilityMode = "run" | "control";

export type ResolvedGatewayAgent = {
	api: ReturnType<typeof createApiClient>;
	agentId: string;
	agentName: string;
	agentHandle: string;
	owner: AgentOwner;
	ownerHandle: string;
};

function normalize(value: string) {
	return value.trim().toLowerCase();
}

export function matchAgentConnections(connections: AgentAuthConnection[], query: string) {
	const trimmed = query.trim();
	const normalized = normalize(trimmed);
	return connections.filter(
		(connection) =>
			connection.authAgentId === trimmed ||
			connection.linkedAgentId === trimmed ||
			normalize(connection.linkedAgentName ?? "") === normalized ||
			normalize(connection.linkedAgentUsername ?? "") === normalized ||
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

export async function resolveGatewayAgent(
	query: string,
	mode: GatewayCapabilityMode = "run",
): Promise<ResolvedGatewayAgent> {
	const connection = selectAgentConnection(listAgentConnections(), query);
	if (!connection) {
		throw new Error(
			`No agent credentials found for "${query}". Run \`yello login --agent\` from the agent environment first.`,
		);
	}

	const api = createApiClient(SERVER_URL, { auth: "agent", agentId: connection.authAgentId });
	const current = await api.refreshCurrentAgentRuntime();
	if (!current) {
		throw new Error(`Agent Auth credentials for "${connection.name}" are no longer active.`);
	}
	const missingCapabilities = getMissingGatewayCapabilities(
		{ ...connection, grantedCapabilities: current.grantedCapabilities },
		mode,
	);
	if (missingCapabilities.length > 0) {
		throw new Error(
			`Agent credentials for "${connection.name}" are missing capabilities: ${missingCapabilities.join(", ")}.`,
		);
	}

	return {
		api,
		agentId: current.agentId,
		agentName: current.agentName,
		agentHandle: formatAgentHandle(current.ownerHandle, current.agentUsername) ?? current.agentName,
		owner: current.owner,
		ownerHandle: current.ownerHandle,
	};
}
