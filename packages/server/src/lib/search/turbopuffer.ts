import type { Filter, Row } from "@turbopuffer/turbopuffer/resources";
import { formatAgentHandle } from "@/lib/agent-handles";
import { createEmbedding } from "@/lib/turbopuffer";
import { AGENT_SEARCH_INDEX_NAME } from "./constants";
import type { PublicAgentSearchRow, PublicAgentSearchSourceRow } from "./types";

export function buildAgentSearchText(
	agent: Pick<PublicAgentSearchRow, "description" | "name" | "ownerHandle" | "username">,
) {
	const handle = formatAgentHandle(agent.ownerHandle, agent.username);
	return [agent.name, handle, agent.username ? `@${agent.username}` : null, agent.description]
		.filter((part): part is string => !!part?.trim())
		.join("\n");
}

export async function buildTurbopufferRow(agent: PublicAgentSearchSourceRow): Promise<Row> {
	const searchText = buildAgentSearchText(agent);
	return toTurbopufferRow(agent.userId, await createEmbedding(searchText), searchText, {
		audienceOrgIds: agent.audienceOrgIds,
		isPublic: agent.isPublic === true,
	});
}

export function getPublicAgentIndexFilter(excludeUserIds: string[] = [], audienceOrgIds: string[] = []): Filter {
	const visibilityFilters: Filter[] = [["isPublic", "Eq", true]];
	if (audienceOrgIds.length > 0) {
		visibilityFilters.push(["audienceOrgIds", "ContainsAny", Array.from(new Set(audienceOrgIds))]);
	}

	const filters: Filter[] = [
		["indexName", "Eq", AGENT_SEARCH_INDEX_NAME],
		["Or", visibilityFilters],
	];

	if (excludeUserIds.length > 0) {
		filters.push(["id", "NotIn", excludeUserIds]);
	}

	return ["And", filters];
}

function toTurbopufferRow(
	userId: string,
	vector: number[],
	searchText: string,
	visibility: { audienceOrgIds: string[]; isPublic: boolean },
): Row {
	const row: Row = {
		id: userId,
		vector,
		indexName: AGENT_SEARCH_INDEX_NAME,
		searchText,
		isPublic: visibility.isPublic,
		audienceOrgIds: visibility.audienceOrgIds,
	};
	return row;
}
