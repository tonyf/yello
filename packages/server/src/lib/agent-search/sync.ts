import { getMissingTurbopufferConfig, getTurbopufferNamespace } from "@/lib/turbopuffer";
import {
	AGENT_SEARCH_SCHEMA,
	DEFAULT_EMBEDDING_CONCURRENCY,
	DEFAULT_WRITE_BATCH_SIZE,
	getAgentSearchNamespaceName,
} from "./constants";
import {
	listPublicAgentSearchRows,
	listPublicAgentSearchRowsByOrganizationId,
	loadPublicAgentSearchSourceByUserId,
} from "./source";
import {
	buildTurbopufferRow,
	buildTurbopufferRows,
	deleteStalePublicAgentRows,
} from "./turbopuffer";
import type {
	AgentSearchBulkMutationResult,
	AgentSearchMutationResult,
	PublicAgentSearchBackfillOptions,
	PublicAgentSearchBackfillResult,
	PublicAgentSearchRow,
} from "./types";
import { buildRealtimeSyncRunId, chunk, parsePositiveInteger } from "./utils";

export async function syncPublicAgentSearchDocumentByUserId(userId: string): Promise<AgentSearchMutationResult> {
	const source = await loadPublicAgentSearchSourceByUserId(userId);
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
		return {
			ok: false,
			reason: `Missing required search index config: ${missing.join(", ")}`,
			userId,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return {
			ok: false,
			reason: "Turbopuffer namespace is not configured",
			userId,
		};
	}

	try {
		const { agentMemberId: _agentMemberId, role: _role, ...agent } = source;
		const row = await buildTurbopufferRow(agent, buildRealtimeSyncRunId());
		await namespace.write({
			upsert_rows: [row],
			distance_metric: "cosine_distance",
			schema: AGENT_SEARCH_SCHEMA,
		});
		return { ok: true, action: "upsert", userId };
	} catch (error) {
		console.warn("[agent-search] Failed to upsert public agent search document", {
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

export async function syncPublicAgentSearchDocumentsByUserId(userId: string): Promise<AgentSearchBulkMutationResult> {
	const result = await syncPublicAgentSearchDocumentByUserId(userId);
	if (!result.ok) {
		return { ok: false, reason: result.reason, scanned: 0, upserted: 0, deleted: 0 };
	}

	return {
		ok: true,
		scanned: 1,
		upserted: result.action === "upsert" ? 1 : 0,
		deleted: result.action === "delete" ? 1 : 0,
	};
}

export async function syncPublicAgentSearchDocumentsByOrganizationId(
	organizationId: string,
): Promise<AgentSearchBulkMutationResult> {
	const agents = await listPublicAgentSearchRowsByOrganizationId(organizationId);
	if (agents.length === 0) {
		return { ok: true, scanned: 0, upserted: 0, deleted: 0 };
	}

	return syncPublicAgentSearchRows({
		agentsToUpsert: agents,
		userIdsToDelete: [],
		scanned: agents.length,
		errorContext: { organizationId },
	});
}

export async function removePublicAgentSearchDocument(userId: string): Promise<AgentSearchMutationResult> {
	const namespaceName = getAgentSearchNamespaceName();
	const missing = getMissingTurbopufferConfig(
		namespaceName,
		"TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE",
	);

	if (missing.length > 0) {
		return {
			ok: false,
			reason: `Missing required search index config: ${missing.join(", ")}`,
			userId,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return {
			ok: false,
			reason: "Turbopuffer namespace is not configured",
			userId,
		};
	}

	try {
		await namespace.write({ deletes: [userId] });
		return { ok: true, action: "delete", userId };
	} catch (error) {
		console.warn("[agent-search] Failed to delete public agent search document", {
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

export async function removePublicAgentSearchDocumentsByUserId(userId: string): Promise<AgentSearchBulkMutationResult> {
	const result = await removePublicAgentSearchDocument(userId);
	if (!result.ok) {
		return { ok: false, reason: result.reason, scanned: 0, upserted: 0, deleted: 0 };
	}

	return { ok: true, scanned: 0, upserted: 0, deleted: 1 };
}

export async function removePublicAgentSearchDocumentsByOrganizationId(
	_organizationId: string,
): Promise<AgentSearchBulkMutationResult> {
	const result = await backfillPublicAgentsToTurbopuffer();
	if (result.skipped) {
		return { ok: false, reason: result.reason, scanned: 0, upserted: 0, deleted: 0 };
	}

	return {
		ok: true,
		scanned: result.scanned,
		upserted: result.indexed,
		deleted: result.staleDeleted,
	};
}

export async function backfillPublicAgentsToTurbopuffer(
	options: PublicAgentSearchBackfillOptions = {},
): Promise<PublicAgentSearchBackfillResult> {
	const namespaceName = getAgentSearchNamespaceName();
	const missing = [
		...getMissingTurbopufferConfig(namespaceName, "TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE"),
		...(!process.env.OPENAI_API_KEY ? ["OPENAI_API_KEY"] : []),
	];

	if (missing.length > 0) {
		return {
			skipped: true,
			reason: `Missing required search index config: ${missing.join(", ")}`,
			namespace: namespaceName,
			scanned: 0,
			indexed: 0,
			staleDeleted: 0,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace || !namespaceName) {
		return {
			skipped: true,
			reason: "Turbopuffer namespace is not configured",
			namespace: namespaceName,
			scanned: 0,
			indexed: 0,
			staleDeleted: 0,
		};
	}

	const batchSize = parsePositiveInteger(options.batchSize, DEFAULT_WRITE_BATCH_SIZE);
	const embeddingConcurrency = parsePositiveInteger(
		options.embeddingConcurrency ?? process.env.AGENT_SEARCH_EMBEDDING_CONCURRENCY,
		DEFAULT_EMBEDDING_CONCURRENCY,
	);
	const runId = options.runId ?? `${new Date().toISOString()}-${crypto.randomUUID()}`;

	const agents = await listPublicAgentSearchRows();
	const rows = await buildTurbopufferRows(agents, runId, embeddingConcurrency);

	let indexed = 0;
	for (const batch of chunk(rows, batchSize)) {
		const response = await namespace.write({
			upsert_rows: batch,
			distance_metric: "cosine_distance",
			schema: AGENT_SEARCH_SCHEMA,
		});
		indexed += response.rows_upserted ?? response.rows_affected ?? batch.length;
	}

	const staleDeleted = await deleteStalePublicAgentRows(namespace, runId, rows.length === 0);

	return {
		skipped: false,
		namespace: namespaceName,
		runId,
		scanned: agents.length,
		indexed,
		staleDeleted,
	};
}

async function syncPublicAgentSearchRows({
	agentsToUpsert,
	userIdsToDelete,
	scanned,
	errorContext,
}: {
	agentsToUpsert: PublicAgentSearchRow[];
	userIdsToDelete: string[];
	scanned: number;
	errorContext: Record<string, string>;
}): Promise<AgentSearchBulkMutationResult> {
	if (agentsToUpsert.length === 0 && userIdsToDelete.length === 0) {
		return { ok: true, scanned, upserted: 0, deleted: 0 };
	}

	const namespaceName = getAgentSearchNamespaceName();
	const missing = getMissingTurbopufferConfig(
		namespaceName,
		"TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE",
	);

	if (missing.length > 0) {
		return {
			ok: false,
			reason: `Missing required search index config: ${missing.join(", ")}`,
			scanned,
			upserted: 0,
			deleted: 0,
		};
	}

	if (agentsToUpsert.length > 0 && !process.env.OPENAI_API_KEY) {
		return {
			ok: false,
			reason: "Missing required search index config: OPENAI_API_KEY",
			scanned,
			upserted: 0,
			deleted: 0,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return {
			ok: false,
			reason: "Turbopuffer namespace is not configured",
			scanned,
			upserted: 0,
			deleted: 0,
		};
	}

	let upserted = 0;
	let deleted = 0;

	try {
		if (agentsToUpsert.length > 0) {
			const rows = await buildTurbopufferRows(
				agentsToUpsert,
				buildRealtimeSyncRunId(),
				DEFAULT_EMBEDDING_CONCURRENCY,
			);

			for (const batch of chunk(rows, DEFAULT_WRITE_BATCH_SIZE)) {
				const response = await namespace.write({
					upsert_rows: batch,
					distance_metric: "cosine_distance",
					schema: AGENT_SEARCH_SCHEMA,
				});
				upserted += response.rows_upserted ?? response.rows_affected ?? batch.length;
			}
		}

		if (userIdsToDelete.length > 0) {
			for (const batch of chunk(userIdsToDelete, DEFAULT_WRITE_BATCH_SIZE)) {
				const response = await namespace.write({ deletes: batch });
				deleted += response.rows_deleted ?? response.rows_affected ?? batch.length;
			}
		}

		return { ok: true, scanned, upserted, deleted };
	} catch (error) {
		console.warn("[agent-search] Failed to sync public agent search documents", {
			error: error instanceof Error ? error.message : String(error),
			...errorContext,
		});
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
			scanned,
			upserted,
			deleted,
		};
	}
}
