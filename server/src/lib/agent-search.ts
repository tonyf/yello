import type { AttributeSchema, Filter, Namespace, Row } from "@turbopuffer/turbopuffer/resources";
import { and, count, desc, eq, ilike, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { PaginatedResponse, PaginationParams } from "@/lib/pagination";
import { buildPaginatedResponse } from "@/lib/pagination";
import { createEmbedding, getMissingTurbopufferConfig, getTurbopufferNamespace } from "@/lib/turbopuffer";

export const AGENT_SEARCH_INDEX_NAME = "public-agent";

const DEFAULT_WRITE_BATCH_SIZE = 100;
const DEFAULT_EMBEDDING_CONCURRENCY = 4;
const HYBRID_SEARCH_CANDIDATE_MULTIPLIER = 5;
const HYBRID_SEARCH_MIN_CANDIDATES = 40;
const HYBRID_SEARCH_MAX_CANDIDATES = 200;
const RECIPROCAL_RANK_FUSION_K = 60;
const STALE_DELETE_ATTEMPT_LIMIT = 100;

const AGENT_SEARCH_SCHEMA = {
	indexName: { type: "string", filterable: true },
	backfillRunId: { type: "string", filterable: true },
	memberId: { type: "string", filterable: true },
	userId: { type: "string", filterable: true },
	organizationId: { type: "string", filterable: true },
	organizationName: { type: "string" },
	name: { type: "string" },
	username: { type: "string", filterable: true },
	description: { type: "string" },
	image: { type: "string" },
	isPublic: { type: "bool", filterable: true },
	joinedAt: { type: "datetime", filterable: true },
	indexedAt: { type: "datetime", filterable: true },
	searchText: { type: "string", full_text_search: true },
} satisfies Record<string, AttributeSchema>;

const PUBLIC_AGENT_SEARCH_SELECT = {
	memberId: schema.member.id,
	userId: schema.user.id,
	organizationId: schema.member.organizationId,
	organizationName: schema.organization.name,
	name: schema.user.name,
	username: schema.user.username,
	description: schema.user.agentDescription,
	image: schema.user.image,
	isPublic: schema.user.isPublic,
	joinedAt: schema.member.createdAt,
};

export type PublicAgentSearchRow = {
	memberId: string;
	userId: string;
	organizationId: string;
	organizationName: string;
	name: string;
	username: string | null;
	description: string | null;
	image: string | null;
	isPublic: boolean | null;
	joinedAt: Date;
};

export type PublicAgentSearchBackfillResult =
	| {
			skipped: true;
			reason: string;
			namespace?: string;
			scanned: 0;
			indexed: 0;
			staleDeleted: 0;
	  }
	| {
			skipped: false;
			namespace: string;
			runId: string;
			scanned: number;
			indexed: number;
			staleDeleted: number;
	  };

export type SearchPublicAgentsOptions = PaginationParams & {
	q?: string | null;
};

export type AgentSearchMutationResult =
	| { ok: true; action: "upsert" | "delete"; memberId: string }
	| { ok: false; reason: string; memberId?: string };

export type AgentSearchBulkMutationResult =
	| { ok: true; scanned: number; upserted: number; deleted: number }
	| { ok: false; reason: string; scanned: number; upserted: number; deleted: number };

type PublicAgentSearchBackfillOptions = {
	batchSize?: number | string;
	embeddingConcurrency?: number | string;
	runId?: string;
};

type RankedSearchRow = {
	id: string;
	score: number;
	firstSeenOrder: number;
};

type PublicAgentSearchSourceRow = PublicAgentSearchRow & {
	role: string;
};

export function getAgentSearchNamespaceName() {
	return process.env.TURBOPUFFER_AGENT_SEARCH_NAMESPACE ?? process.env.TURBOPUFFER_NAMESPACE;
}

export function buildAgentSearchText(
	agent: Pick<PublicAgentSearchRow, "description" | "name" | "organizationName" | "username">,
) {
	return [agent.name, agent.username ? `@${agent.username}` : null, agent.description, agent.organizationName]
		.filter((part): part is string => !!part?.trim())
		.join("\n");
}

export async function syncPublicAgentSearchDocumentByUserId(userId: string): Promise<AgentSearchMutationResult> {
	const source = await loadPublicAgentSearchSourceByUserId(userId);
	if (!source) {
		return { ok: false, reason: "Agent search source row was not found" };
	}

	if (source.role !== "agent" || source.isPublic !== true) {
		return removePublicAgentSearchDocument(source.memberId);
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
			memberId: source.memberId,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return {
			ok: false,
			reason: "Turbopuffer namespace is not configured",
			memberId: source.memberId,
		};
	}

	try {
		const row = await buildTurbopufferRow(source, buildRealtimeSyncRunId());
		await namespace.write({
			upsert_rows: [row],
			distance_metric: "cosine_distance",
			schema: AGENT_SEARCH_SCHEMA,
		});
		return { ok: true, action: "upsert", memberId: source.memberId };
	} catch (error) {
		console.warn("[agent-search] Failed to upsert public agent search document", {
			error: error instanceof Error ? error.message : String(error),
			memberId: source.memberId,
			userId,
		});
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
			memberId: source.memberId,
		};
	}
}

export async function syncPublicAgentSearchDocumentsByUserId(userId: string): Promise<AgentSearchBulkMutationResult> {
	const sources = await loadPublicAgentSearchSourcesByUserId(userId);
	if (sources.length === 0) {
		return { ok: true, scanned: 0, upserted: 0, deleted: 0 };
	}

	const agentsToUpsert: PublicAgentSearchRow[] = [];
	const memberIdsToDelete: string[] = [];

	for (const source of sources) {
		if (source.role === "agent" && source.isPublic === true) {
			const { role: _role, ...agent } = source;
			agentsToUpsert.push(agent);
			continue;
		}

		memberIdsToDelete.push(source.memberId);
	}

	return syncPublicAgentSearchRows({
		agentsToUpsert,
		memberIdsToDelete,
		scanned: sources.length,
		errorContext: { userId },
	});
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
		memberIdsToDelete: [],
		scanned: agents.length,
		errorContext: { organizationId },
	});
}

export async function removePublicAgentSearchDocument(memberId: string): Promise<AgentSearchMutationResult> {
	const namespaceName = getAgentSearchNamespaceName();
	const missing = getMissingTurbopufferConfig(
		namespaceName,
		"TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE",
	);

	if (missing.length > 0) {
		return {
			ok: false,
			reason: `Missing required search index config: ${missing.join(", ")}`,
			memberId,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return {
			ok: false,
			reason: "Turbopuffer namespace is not configured",
			memberId,
		};
	}

	try {
		await namespace.write({ deletes: [memberId] });
		return { ok: true, action: "delete", memberId };
	} catch (error) {
		console.warn("[agent-search] Failed to delete public agent search document", {
			error: error instanceof Error ? error.message : String(error),
			memberId,
		});
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
			memberId,
		};
	}
}

export async function removePublicAgentSearchDocumentsByUserId(userId: string): Promise<AgentSearchBulkMutationResult> {
	return removePublicAgentSearchDocumentsByFilter(
		[
			"And",
			[
				["indexName", "Eq", AGENT_SEARCH_INDEX_NAME],
				["userId", "Eq", userId],
			],
		],
		{ userId },
	);
}

export async function removePublicAgentSearchDocumentsByOrganizationId(
	organizationId: string,
): Promise<AgentSearchBulkMutationResult> {
	return removePublicAgentSearchDocumentsByFilter(
		[
			"And",
			[
				["indexName", "Eq", AGENT_SEARCH_INDEX_NAME],
				["organizationId", "Eq", organizationId],
			],
		],
		{ organizationId },
	);
}

export async function searchPublicAgents({
	q,
	page,
	pageSize,
}: SearchPublicAgentsOptions): Promise<PaginatedResponse<PublicAgentSearchRow>> {
	const search = q?.trim();

	if (!search) {
		return searchPublicAgentsFromDb({ page, pageSize });
	}

	const namespaceName = getAgentSearchNamespaceName();
	const missing = [
		...getMissingTurbopufferConfig(namespaceName, "TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE"),
		...(!process.env.OPENAI_API_KEY ? ["OPENAI_API_KEY"] : []),
	];

	if (missing.length > 0) {
		return searchPublicAgentsFromDb({ q: search, page, pageSize });
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return searchPublicAgentsFromDb({ q: search, page, pageSize });
	}

	try {
		const ranking = await hybridSearchPublicAgentRows(namespace, search, page, pageSize);
		if (ranking.length === 0) {
			return buildPaginatedResponse([], 0, { page, pageSize });
		}

		const hydratedRows = await hydratePublicAgentRows(ranking.map((row) => row.id));
		const hydratedRowsById = new Map(hydratedRows.map((row) => [row.memberId, row]));
		const orderedRows = ranking
			.map((row) => hydratedRowsById.get(row.id))
			.filter((row): row is PublicAgentSearchRow => !!row);

		return buildPaginatedResponse(orderedRows.slice((page - 1) * pageSize, page * pageSize), orderedRows.length, {
			page,
			pageSize,
		});
	} catch (error) {
		console.warn("[agent-search] Hybrid search failed, falling back to DB", {
			error: error instanceof Error ? error.message : String(error),
			namespace: namespaceName,
		});
		return searchPublicAgentsFromDb({ q: search, page, pageSize });
	}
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

async function listPublicAgentSearchRows(): Promise<PublicAgentSearchRow[]> {
	return db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(and(eq(schema.member.role, "agent"), eq(schema.user.isPublic, true)))
		.orderBy(desc(schema.member.createdAt), schema.user.id);
}

async function listPublicAgentSearchRowsByOrganizationId(organizationId: string): Promise<PublicAgentSearchRow[]> {
	return db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(
			and(
				eq(schema.member.organizationId, organizationId),
				eq(schema.member.role, "agent"),
				eq(schema.user.isPublic, true),
			),
		)
		.orderBy(desc(schema.member.createdAt), schema.user.id);
}

async function loadPublicAgentSearchSourceByUserId(userId: string): Promise<PublicAgentSearchSourceRow | null> {
	const [row] = await db
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			role: schema.member.role,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(eq(schema.member.userId, userId))
		.orderBy(desc(schema.member.createdAt), schema.member.id)
		.limit(1);

	return row ?? null;
}

async function loadPublicAgentSearchSourcesByUserId(userId: string): Promise<PublicAgentSearchSourceRow[]> {
	return db
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			role: schema.member.role,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(eq(schema.member.userId, userId))
		.orderBy(desc(schema.member.createdAt), schema.member.id);
}

async function searchPublicAgentsFromDb({
	q,
	page,
	pageSize,
}: SearchPublicAgentsOptions): Promise<PaginatedResponse<PublicAgentSearchRow>> {
	const searchFilter = q
		? or(
				ilike(schema.user.name, `%${q}%`),
				ilike(schema.user.username, `%${q}%`),
				ilike(schema.user.agentDescription, `%${q}%`),
				ilike(schema.organization.name, `%${q}%`),
			)
		: undefined;

	const conditions = [
		eq(schema.member.role, "agent"),
		eq(schema.user.isPublic, true),
		...(searchFilter ? [searchFilter] : []),
	];

	const [totalRow] = await db
		.select({ count: count() })
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(and(...conditions));

	const rows = await db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(and(...conditions))
		.orderBy(desc(schema.member.createdAt), schema.user.id)
		.limit(pageSize)
		.offset((page - 1) * pageSize);

	return buildPaginatedResponse(rows, Number(totalRow?.count ?? 0), { page, pageSize });
}

async function hybridSearchPublicAgentRows(namespace: Namespace, search: string, page: number, pageSize: number) {
	const candidateLimit = getHybridCandidateLimit(page, pageSize);
	const filter = getPublicAgentIndexFilter();
	const queryVector = await createEmbedding(search);

	const response = await namespace.multiQuery({
		queries: [
			{
				distance_metric: "cosine_distance",
				filters: filter,
				rank_by: ["vector", "ANN", queryVector],
				limit: candidateLimit,
			},
			{
				filters: filter,
				rank_by: ["searchText", "BM25", search, { last_as_prefix: true }],
				limit: candidateLimit,
			},
		],
	});

	return reciprocalRankFusion([response.results[0]?.rows ?? [], response.results[1]?.rows ?? []]);
}

async function hydratePublicAgentRows(memberIds: string[]) {
	if (memberIds.length === 0) {
		return [];
	}

	return db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.where(
			and(eq(schema.member.role, "agent"), eq(schema.user.isPublic, true), inArray(schema.member.id, memberIds)),
		);
}

async function buildTurbopufferRows(
	agents: PublicAgentSearchRow[],
	runId: string,
	embeddingConcurrency: number,
): Promise<Row[]> {
	const rows: Row[] = [];

	for (const batch of chunk(agents, embeddingConcurrency)) {
		rows.push(
			...(await Promise.all(
				batch.map(async (agent) => {
					return buildTurbopufferRow(agent, runId);
				}),
			)),
		);
	}

	return rows;
}

async function buildTurbopufferRow(agent: PublicAgentSearchRow, runId: string): Promise<Row> {
	const indexedAt = new Date().toISOString();
	const searchText = buildAgentSearchText(agent);
	return toTurbopufferRow(agent, await createEmbedding(searchText), runId, indexedAt, searchText);
}

async function syncPublicAgentSearchRows({
	agentsToUpsert,
	memberIdsToDelete,
	scanned,
	errorContext,
}: {
	agentsToUpsert: PublicAgentSearchRow[];
	memberIdsToDelete: string[];
	scanned: number;
	errorContext: Record<string, string>;
}): Promise<AgentSearchBulkMutationResult> {
	if (agentsToUpsert.length === 0 && memberIdsToDelete.length === 0) {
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

		if (memberIdsToDelete.length > 0) {
			for (const batch of chunk(memberIdsToDelete, DEFAULT_WRITE_BATCH_SIZE)) {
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

function toTurbopufferRow(
	agent: PublicAgentSearchRow,
	vector: number[],
	runId: string,
	indexedAt: string,
	searchText: string,
): Row {
	return {
		id: agent.memberId,
		vector,
		indexName: AGENT_SEARCH_INDEX_NAME,
		backfillRunId: runId,
		memberId: agent.memberId,
		userId: agent.userId,
		organizationId: agent.organizationId,
		organizationName: agent.organizationName,
		name: agent.name,
		username: agent.username ?? "",
		description: agent.description ?? "",
		image: agent.image ?? "",
		isPublic: agent.isPublic === true,
		joinedAt: agent.joinedAt.toISOString(),
		indexedAt,
		searchText,
	};
}

async function deleteStalePublicAgentRows(namespace: Namespace, runId: string, deleteAllPublicAgentRows: boolean) {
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

async function removePublicAgentSearchDocumentsByFilter(
	filter: Filter,
	errorContext: Record<string, string>,
): Promise<AgentSearchBulkMutationResult> {
	const namespaceName = getAgentSearchNamespaceName();
	const missing = getMissingTurbopufferConfig(
		namespaceName,
		"TURBOPUFFER_AGENT_SEARCH_NAMESPACE or TURBOPUFFER_NAMESPACE",
	);

	if (missing.length > 0) {
		return {
			ok: false,
			reason: `Missing required search index config: ${missing.join(", ")}`,
			scanned: 0,
			upserted: 0,
			deleted: 0,
		};
	}

	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		return {
			ok: false,
			reason: "Turbopuffer namespace is not configured",
			scanned: 0,
			upserted: 0,
			deleted: 0,
		};
	}

	try {
		return {
			ok: true,
			scanned: 0,
			upserted: 0,
			deleted: await deletePublicAgentRowsByFilter(namespace, filter),
		};
	} catch (error) {
		console.warn("[agent-search] Failed to delete public agent search documents", {
			error: error instanceof Error ? error.message : String(error),
			...errorContext,
		});
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
			scanned: 0,
			upserted: 0,
			deleted: 0,
		};
	}
}

async function deletePublicAgentRowsByFilter(namespace: Namespace, filter: Filter) {
	let deleted = 0;

	for (let attempt = 0; attempt < STALE_DELETE_ATTEMPT_LIMIT; attempt++) {
		const response = await namespace.write({
			delete_by_filter: filter,
			delete_by_filter_allow_partial: true,
		});
		deleted += response.rows_deleted ?? response.rows_affected ?? 0;

		if (!response.rows_remaining) {
			return deleted;
		}
	}

	throw new Error("Turbopuffer public-agent deletion did not complete");
}

function reciprocalRankFusion(resultLists: Row[][], k = RECIPROCAL_RANK_FUSION_K): RankedSearchRow[] {
	const scores = new Map<string, RankedSearchRow>();

	for (const [listIndex, results] of resultLists.entries()) {
		for (const [resultIndex, result] of results.entries()) {
			const id = String(result.id);
			const current = scores.get(id);
			const score = (current?.score ?? 0) + 1 / (k + resultIndex + 1);
			scores.set(id, {
				id,
				score,
				firstSeenOrder: current?.firstSeenOrder ?? listIndex * HYBRID_SEARCH_MAX_CANDIDATES + resultIndex,
			});
		}
	}

	return Array.from(scores.values()).sort(
		(left, right) =>
			right.score - left.score || left.firstSeenOrder - right.firstSeenOrder || left.id.localeCompare(right.id),
	);
}

function chunk<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		chunks.push(items.slice(index, index + size));
	}
	return chunks;
}

function parsePositiveInteger(value: string | number | undefined, fallback: number) {
	const parsed = typeof value === "number" ? value : Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildRealtimeSyncRunId() {
	return `realtime:${new Date().toISOString()}`;
}

function getPublicAgentIndexFilter(): Filter {
	return [
		"And",
		[
			["indexName", "Eq", AGENT_SEARCH_INDEX_NAME],
			["isPublic", "Eq", true],
		],
	];
}

function getHybridCandidateLimit(page: number, pageSize: number) {
	return Math.min(
		Math.max(page * pageSize * HYBRID_SEARCH_CANDIDATE_MULTIPLIER, HYBRID_SEARCH_MIN_CANDIDATES),
		HYBRID_SEARCH_MAX_CANDIDATES,
	);
}
