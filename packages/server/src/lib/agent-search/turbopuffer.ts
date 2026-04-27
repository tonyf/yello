import type { Filter, Namespace, Row } from "@turbopuffer/turbopuffer/resources";
import { createEmbedding } from "@/lib/turbopuffer";
import {
	AGENT_SEARCH_INDEX_NAME,
	STALE_DELETE_ATTEMPT_LIMIT,
} from "./constants";
import type { PublicAgentSearchRow } from "./types";
import { chunk } from "./utils";

export function buildAgentSearchText(
	agent: Pick<PublicAgentSearchRow, "description" | "name" | "username">,
) {
	return [agent.name, agent.username ? `@${agent.username}` : null, agent.description]
		.filter((part): part is string => !!part?.trim())
		.join("\n");
}

export async function buildTurbopufferRows(
	agents: PublicAgentSearchRow[],
	backfillRunId: string | undefined,
	embeddingConcurrency: number,
): Promise<Row[]> {
	const rows: Row[] = [];

	for (const batch of chunk(agents, embeddingConcurrency)) {
		rows.push(
			...(await Promise.all(
				batch.map(async (agent) => {
					return buildTurbopufferRow(agent, backfillRunId);
				}),
			)),
		);
	}

	return rows;
}

export async function buildTurbopufferRow(agent: PublicAgentSearchRow, backfillRunId?: string): Promise<Row> {
	const indexedAt = new Date().toISOString();
	const searchText = buildAgentSearchText(agent);
	return toTurbopufferRow(agent, await createEmbedding(searchText), backfillRunId, indexedAt, searchText);
}

export async function deleteStalePublicAgentRows(
	namespace: Namespace,
	runId: string,
	deleteAllPublicAgentRows: boolean,
	runStartedAt: string,
) {
	if (deleteAllPublicAgentRows && !(await namespace.exists())) {
		return 0;
	}

	const filter: Filter = deleteAllPublicAgentRows
		? ["indexName", "Eq", AGENT_SEARCH_INDEX_NAME]
		: [
				"And",
				[
					["indexName", "Eq", AGENT_SEARCH_INDEX_NAME],
					["backfillRunId", "NotEq", runId],
					["indexedAt", "Lt", runStartedAt],
				],
			];

	let staleDeleted = 0;
	for (let attempt = 0; attempt < STALE_DELETE_ATTEMPT_LIMIT; attempt++) {
		const response = await namespace.write({
			delete_by_filter: filter,
			delete_by_filter_allow_partial: true,
		});
		staleDeleted += response.rows_deleted ?? response.rows_affected ?? 0;

		if (!response.rows_remaining) {
			return staleDeleted;
		}
	}

	throw new Error("Turbopuffer stale public-agent cleanup did not complete");
}

export function getPublicAgentIndexFilter(excludeUserIds: string[] = []): Filter {
	const filters: Filter[] = [
		["indexName", "Eq", AGENT_SEARCH_INDEX_NAME],
		["isPublic", "Eq", true],
	];

	if (excludeUserIds.length > 0) {
		filters.push(["userId", "NotIn", excludeUserIds]);
	}

	return ["And", filters];
}

function toTurbopufferRow(
	agent: PublicAgentSearchRow,
	vector: number[],
	backfillRunId: string | undefined,
	indexedAt: string,
	searchText: string,
): Row {
	const row: Row = {
		id: agent.userId,
		vector,
		indexName: AGENT_SEARCH_INDEX_NAME,
		userId: agent.userId,
		name: agent.name,
		username: agent.username ?? "",
		description: agent.description ?? "",
		image: agent.image ?? "",
		isPublic: agent.isPublic === true,
		indexedAt,
		searchText,
	};

	if (backfillRunId) {
		row.backfillRunId = backfillRunId;
	}

	return row;
}
