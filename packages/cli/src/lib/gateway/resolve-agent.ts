import type { Agent, AgentOwner } from "@yellobook/core";
import {
	clearPersistentAgentApiKey,
	createApiClient,
	formatAgentHandle,
	listPersistentAgentApiKeys,
	loadPersistentAgentApiKey,
	savePersistentAgentApiKey,
} from "@yellobook/core";
import { SERVER_URL } from "../runtime.js";

export type GatewayCapabilityMode = "run" | "control";

export type ResolvedGatewayAgent = {
	api: ReturnType<typeof createApiClient>;
	agentId: string;
	agentName: string;
	agentHandle: string;
	owner: AgentOwner;
	ownerHandle: string;
};

type GatewayIdentity = Pick<Agent, "agentId" | "name" | "username" | "ownerHandle">;

function matches(agent: GatewayIdentity, query: string) {
	const normalized = query.trim().toLowerCase();
	return (
		agent.agentId === query ||
		agent.username.toLowerCase() === normalized ||
		agent.name.toLowerCase() === normalized ||
		formatAgentHandle(agent.ownerHandle, agent.username)?.toLowerCase() === normalized
	);
}

export function selectPersistentAgent(agents: Agent[], query: string) {
	const candidates = agents.filter((agent) => agent.kind === "persistent" && matches(agent, query));
	if (candidates.length === 0) throw new Error(`Persistent agent "${query}" was not found.`);
	if (candidates.length > 1) {
		throw new Error(
			`Agent name "${query}" is ambiguous: ${candidates.map((agent) => `${agent.ownerHandle}/${agent.username}`).join(", ")}.`,
		);
	}
	return candidates[0] as Agent;
}

function resolved(api: ReturnType<typeof createApiClient>, agent: Agent): ResolvedGatewayAgent {
	return {
		api,
		agentId: agent.agentId,
		agentName: agent.name,
		agentHandle: formatAgentHandle(agent.ownerHandle, agent.username) ?? agent.name,
		owner: agent.owner,
		ownerHandle: agent.ownerHandle,
	};
}

export async function resolveGatewayAgent(
	query: string,
	mode: GatewayCapabilityMode = "run",
): Promise<ResolvedGatewayAgent> {
	// An environment key is already the durable agent credential. It must match
	// the requested gateway identity and never falls back to a human session.
	if (process.env.YELLO_API_KEY) {
		const api = createApiClient(SERVER_URL, { auth: "agent" });
		const current = await api.refreshCurrentAgentRuntime();
		if (!current || current.kind !== "persistent")
			throw new Error("YELLO_API_KEY is not a valid persistent agent key.");
		const identity: GatewayIdentity = {
			agentId: current.agentId,
			name: current.agentName,
			username: current.agentUsername ?? "",
			ownerHandle: current.ownerHandle,
		};
		if (!matches(identity, query)) {
			throw new Error(
				`YELLO_API_KEY belongs to ${formatAgentHandle(current.ownerHandle, current.agentUsername)}, not "${query}".`,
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

	const normalizedQuery = query.trim().toLowerCase();
	const localCredentials = listPersistentAgentApiKeys().filter((credential) => {
		const handle = formatAgentHandle(credential.ownerHandle, credential.agentUsername);
		return (
			credential.baseUrl.replace(/\/$/, "") === SERVER_URL.replace(/\/$/, "") &&
			(credential.agentId === query ||
				credential.agentName?.toLowerCase() === normalizedQuery ||
				credential.agentUsername?.toLowerCase() === normalizedQuery ||
				handle?.toLowerCase() === normalizedQuery)
		);
	});
	if (localCredentials.length > 1)
		throw new Error(`Gateway agent "${query}" is ambiguous; use its id or full handle.`);
	const localCredential = localCredentials[0];
	if (localCredential) {
		const api = createApiClient(SERVER_URL, { auth: "agent", apiKey: localCredential.key });
		const current = await api.refreshCurrentAgentRuntime();
		if (current?.agentId === localCredential.agentId && current.kind === "persistent") {
			return {
				api,
				agentId: current.agentId,
				agentName: current.agentName,
				agentHandle: formatAgentHandle(current.ownerHandle, current.agentUsername) ?? current.agentName,
				owner: current.owner,
				ownerHandle: current.ownerHandle,
			};
		}
		clearPersistentAgentApiKey(localCredential.agentId);
	}

	const humanApi = createApiClient(SERVER_URL, { auth: "human" });
	const session = await humanApi.getSession();
	if (!session) throw new Error("Sign in with `yello login` or set YELLO_API_KEY.");
	const agent = selectPersistentAgent(await humanApi.listOwnerScopeAgents(), query);

	const stored = loadPersistentAgentApiKey(agent.agentId);
	if (stored?.baseUrl.replace(/\/$/, "") === SERVER_URL.replace(/\/$/, "")) {
		const api = createApiClient(SERVER_URL, { auth: "agent", apiKey: stored.key });
		const current = await api.refreshCurrentAgentRuntime();
		if (current?.agentId === agent.agentId) return resolved(api, agent);
		clearPersistentAgentApiKey(agent.agentId);
	}

	if (mode === "control") return resolved(humanApi, agent);

	const created = await humanApi.createAgentApiKey(agent.agentId, "Yello gateway");
	savePersistentAgentApiKey({
		baseUrl: SERVER_URL,
		agentId: agent.agentId,
		agentName: agent.name,
		agentUsername: agent.username,
		ownerHandle: agent.ownerHandle,
		owner: agent.owner,
		key: created.key,
	});
	return resolved(createApiClient(SERVER_URL, { auth: "agent", apiKey: created.key }), agent);
}
