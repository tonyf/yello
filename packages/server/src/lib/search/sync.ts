import { logger } from "@/lib/logger";
import { getMissingTurbopufferConfig, getTurbopufferNamespace } from "@/lib/turbopuffer";
import { AGENT_SEARCH_SCHEMA, getAgentSearchNamespaceName } from "./constants";
import { loadPublicAgentSearchSourceByUserId, type PublicAgentSearchSourceDb } from "./source";
import { buildTurbopufferRow } from "./turbopuffer";
import type { AgentSearchMutationResult } from "./types";

export class AgentSearchMutationError extends Error {
	constructor(reason: string) {
		super(`Public agent search sync failed: ${reason}`);
		this.name = "AgentSearchMutationError";
	}
}

export function assertAgentSearchMutationSucceeded(result: AgentSearchMutationResult) {
	if (!result.ok) {
		throw new AgentSearchMutationError(result.reason);
	}
}

/**
 * Unconfigured search indexing skips the mutation instead of failing it: agent CRUD must not
 * depend on optional infrastructure, and search queries already fall back to the database.
 */
function searchSyncSkipped(userId: string, reason: string): AgentSearchMutationResult {
	logger.warn("[agent-search] Skipping search index sync", { reason, userId });
	return { ok: true, action: "skipped", reason, userId };
}

export async function syncPublicAgentSearchDocumentByUserId(
	userId: string,
	database?: PublicAgentSearchSourceDb,
): Promise<AgentSearchMutationResult> {
	const source = await loadPublicAgentSearchSourceByUserId(userId, database);
	if (!source) {
		return removePublicAgentSearchDocument(userId);
	}

	if (source.role !== "agent" || source.isPublic !== true || !source.agentMemberId) {
		return removePublicAgentSearchDocument(userId);
	}

	const namespaceName = getAgentSearchNamespaceName();
	const missing = [
		...getMissingTurbopufferConfig(namespaceName, "TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE"),
		...(!process.env.OPENAI_API_KEY ? ["OPENAI_API_KEY"] : []),
	];

	if (missing.length > 0) {
		return searchSyncSkipped(userId, `Missing search index config: ${missing.join(", ")}`);
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return searchSyncSkipped(userId, "Turbopuffer namespace is not configured");
	}

	try {
		const { agentMemberId: _agentMemberId, role: _role, ...agent } = source;
		const row = await buildTurbopufferRow(agent);
		await namespace.write({
			upsert_rows: [row],
			distance_metric: "cosine_distance",
			schema: AGENT_SEARCH_SCHEMA,
		});
		return { ok: true, action: "upsert", userId };
	} catch (error) {
		logger.warn("[agent-search] Failed to upsert public agent search document", {
			error: error instanceof Error ? error.message : String(error),
			userId,
		});
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
			userId,
		};
	}
}

export async function removePublicAgentSearchDocument(userId: string): Promise<AgentSearchMutationResult> {
	const namespaceName = getAgentSearchNamespaceName();
	const missing = getMissingTurbopufferConfig(
		namespaceName,
		"TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE",
	);

	if (missing.length > 0) {
		return searchSyncSkipped(userId, `Missing search index config: ${missing.join(", ")}`);
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return searchSyncSkipped(userId, "Turbopuffer namespace is not configured");
	}

	try {
		await namespace.write({ deletes: [userId] });
		return { ok: true, action: "delete", userId };
	} catch (error) {
		logger.warn("[agent-search] Failed to delete public agent search document", {
			error: error instanceof Error ? error.message : String(error),
			userId,
		});
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
			userId,
		};
	}
}
