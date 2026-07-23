import { formatAgentHandle } from "@server/features/agents/agent-handles";
import { createEmbedding } from "@server/infra/turbopuffer";
import type { Filter, Row } from "@turbopuffer/turbopuffer/resources";
import { AGENT_SEARCH_INDEX_NAME, AGENT_SEARCH_READ_INDEX_NAMES } from "./constants";
import type { AgentSearchIndexRow, AgentSearchSourceRow } from "./types";

export function buildAgentSearchText(
	agent: Pick<AgentSearchIndexRow, "description" | "name" | "ownerHandle" | "username">,
) {
	const handle = formatAgentHandle(agent.ownerHandle, agent.username);
	return [agent.name, handle, agent.username ? `@${agent.username}` : null, agent.description]
		.filter((part): part is string => !!part?.trim())
		.join("\n");
}

export async function buildTurbopufferRow(agent: AgentSearchSourceRow): Promise<Row> {
	const searchText = buildAgentSearchText(agent);
	return toTurbopufferRow(agent.userId, await createEmbedding(searchText), searchText, {
		audienceOrgIds: agent.audienceOrgIds,
		isPublic: agent.isPublic === true,
	});
}

export function getAgentDirectoryIndexFilter(
	excludedAgentUserIds: string[] = [],
	audienceOrgIds: string[] = [],
): Filter {
	const visibilityFilters: Filter[] = [["isPublic", "Eq", true]];
	if (audienceOrgIds.length > 0) {
		visibilityFilters.push(["audienceOrgIds", "ContainsAny", Array.from(new Set(audienceOrgIds))]);
	}

	const filters: Filter[] = [
		["indexName", "In", [...AGENT_SEARCH_READ_INDEX_NAMES]],
		["Or", visibilityFilters],
	];

	if (excludedAgentUserIds.length > 0) {
		filters.push(["id", "NotIn", excludedAgentUserIds]);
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
