import type { Filter, Row } from "@turbopuffer/turbopuffer/resources";
import { createEmbedding } from "@/lib/turbopuffer";
import { AGENT_SEARCH_INDEX_NAME } from "./constants";
import type { PublicAgentSearchRow } from "./types";

export function buildAgentSearchText(
	agent: Pick<PublicAgentSearchRow, "description" | "name" | "organizationSlug" | "username">,
) {
	const handle = agent.organizationSlug && agent.username ? `${agent.organizationSlug}/${agent.username}` : null;
	return [agent.name, handle, agent.username ? `@${agent.username}` : null, agent.description]
		.filter((part): part is string => !!part?.trim())
		.join("\n");
}

export async function buildTurbopufferRow(agent: PublicAgentSearchRow): Promise<Row> {
	const searchText = buildAgentSearchText(agent);
	return toTurbopufferRow(agent.userId, await createEmbedding(searchText), searchText);
}

export function getPublicAgentIndexFilter(excludeUserIds: string[] = []): Filter {
	const filters: Filter[] = [["indexName", "Eq", AGENT_SEARCH_INDEX_NAME]];

	if (excludeUserIds.length > 0) {
		filters.push(["id", "NotIn", excludeUserIds]);
	}

	return ["And", filters];
}

function toTurbopufferRow(userId: string, vector: number[], searchText: string): Row {
	const row: Row = {
		id: userId,
		vector,
		indexName: AGENT_SEARCH_INDEX_NAME,
		searchText,
	};
	return row;
}
