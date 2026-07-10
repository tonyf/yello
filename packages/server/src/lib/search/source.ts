import { aliasedTable, and, countDistinct, desc, eq, ilike, inArray, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { PaginatedResponse } from "@/lib/pagination";
import { buildPaginatedResponse } from "@/lib/pagination";
import { buildInfiniteAgentSearchResponse } from "./response";
import type {
	InfiniteSearchResponse,
	PublicAgentSearchRow,
	PublicAgentSearchSourceRow,
	SearchPublicAgentsOptions,
} from "./types";

export type PublicAgentSearchSourceDb = Pick<typeof db, "select">;

const PUBLIC_AGENT_SEARCH_SELECT = {
	userId: schema.user.id,
	name: schema.user.name,
	username: schema.user.username,
	description: schema.user.agentDescription,
	image: schema.user.image,
	isPublic: schema.user.isPublic,
};

function activeAgentAndOwnerCondition(ownerUser: typeof schema.user) {
	return sql<boolean>`coalesce(${schema.user.banned}, false) = false and coalesce(${ownerUser.banned}, false) = false`;
}

export async function loadPublicAgentSearchSourceByUserId(
	userId: string,
	database: PublicAgentSearchSourceDb = db,
): Promise<PublicAgentSearchSourceRow | null> {
	const ownerUser = aliasedTable(schema.user, "owner_user");
	const [row] = await database
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			ownerHandle: sql<string | null>`coalesce(${ownerUser.username}, ${schema.organization.slug})`,
			hasOwnership: sql<boolean>`${schema.agentOwnership.agentUserId} is not null`,
			role: schema.user.role,
		})
		.from(schema.user)
		.leftJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.leftJoin(
			ownerUser,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(ownerUser.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.where(and(eq(schema.user.id, userId), activeAgentAndOwnerCondition(ownerUser)))
		.limit(1);

	const sourceRow = row as
		| (Omit<PublicAgentSearchSourceRow, "audienceOrgIds"> & { hasOwnership: boolean })
		| undefined;
	if (!sourceRow) {
		return null;
	}

	const audienceRows = await database
		.select({ audienceOrgId: schema.agentVisibilityGrant.audienceOrgId })
		.from(schema.agentVisibilityGrant)
		.where(eq(schema.agentVisibilityGrant.agentUserId, userId));

	return {
		...sourceRow,
		audienceOrgIds: Array.from(new Set(audienceRows.map((grant) => grant.audienceOrgId))),
	};
}

export async function searchPublicAgentsFromDb({
	audienceOrgIds = [],
	q,
	page,
	pageSize,
}: SearchPublicAgentsOptions): Promise<PaginatedResponse<PublicAgentSearchRow>> {
	const ownerUser = aliasedTable(schema.user, "owner_user");
	const ownerHandle = sql<string | null>`coalesce(${ownerUser.username}, ${schema.organization.slug})`;
	const searchFilter = q
		? or(
				ilike(schema.user.name, `%${q}%`),
				ilike(schema.user.username, `%${q}%`),
				ilike(ownerHandle, `%${q}%`),
				ilike(sql<string>`${ownerHandle} || '/' || ${schema.user.username}`, `%${q}%`),
				ilike(schema.user.agentDescription, `%${q}%`),
			)
		: undefined;
	const visibilityFilter = buildAgentSearchVisibilityFilter(audienceOrgIds);

	const conditions = [
		eq(schema.user.role, "agent"),
		activeAgentAndOwnerCondition(ownerUser),
		visibilityFilter,
		...(searchFilter ? [searchFilter] : []),
	];

	const [totalRow] = await db
		.select({ count: countDistinct(schema.user.id) })
		.from(schema.user)
		.innerJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.leftJoin(
			ownerUser,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(ownerUser.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.leftJoin(schema.agentVisibilityGrant, eq(schema.agentVisibilityGrant.agentUserId, schema.user.id))
		.where(and(...conditions));

	const rows = await db
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			ownerHandle,
		})
		.from(schema.user)
		.innerJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.leftJoin(
			ownerUser,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(ownerUser.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.leftJoin(schema.agentVisibilityGrant, eq(schema.agentVisibilityGrant.agentUserId, schema.user.id))
		.where(and(...conditions))
		.groupBy(...getPublicAgentUserGroupByColumns(ownerUser))
		.orderBy(desc(schema.user.createdAt), schema.user.id)
		.limit(pageSize)
		.offset((page - 1) * pageSize);

	const countValue = (totalRow as { count?: number | string | bigint } | undefined)?.count ?? 0;
	return buildPaginatedResponse(rows as PublicAgentSearchRow[], Number(countValue), { page, pageSize });
}

export async function searchPublicAgentsFromDbInfinite({
	audienceOrgIds = [],
	excludeUserIds = [],
	q,
	pageSize,
}: SearchPublicAgentsOptions): Promise<InfiniteSearchResponse<PublicAgentSearchRow>> {
	const ownerUser = aliasedTable(schema.user, "owner_user");
	const ownerHandle = sql<string | null>`coalesce(${ownerUser.username}, ${schema.organization.slug})`;
	const searchFilter = q
		? or(
				ilike(schema.user.name, `%${q}%`),
				ilike(schema.user.username, `%${q}%`),
				ilike(ownerHandle, `%${q}%`),
				ilike(sql<string>`${ownerHandle} || '/' || ${schema.user.username}`, `%${q}%`),
				ilike(schema.user.agentDescription, `%${q}%`),
			)
		: undefined;
	const visibilityFilter = buildAgentSearchVisibilityFilter(audienceOrgIds);

	const conditions = [
		eq(schema.user.role, "agent"),
		activeAgentAndOwnerCondition(ownerUser),
		visibilityFilter,
		...(searchFilter ? [searchFilter] : []),
		...(excludeUserIds.length > 0 ? [notInArray(schema.user.id, excludeUserIds)] : []),
	];

	const rows = await db
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			ownerHandle,
		})
		.from(schema.user)
		.innerJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.leftJoin(
			ownerUser,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(ownerUser.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.leftJoin(schema.agentVisibilityGrant, eq(schema.agentVisibilityGrant.agentUserId, schema.user.id))
		.where(and(...conditions))
		.groupBy(...getPublicAgentUserGroupByColumns(ownerUser))
		.orderBy(desc(schema.user.createdAt), schema.user.id)
		.limit(pageSize + 1);

	const searchRows = rows as PublicAgentSearchRow[];
	return buildInfiniteAgentSearchResponse(
		searchRows.slice(0, pageSize),
		pageSize,
		excludeUserIds,
		searchRows.length > pageSize,
	);
}

export async function hydratePublicAgentRows(
	userIds: string[],
	audienceOrgIds: string[] = [],
): Promise<PublicAgentSearchRow[]> {
	if (userIds.length === 0) {
		return [];
	}

	const ownerUser = aliasedTable(schema.user, "owner_user");
	const ownerHandle = sql<string | null>`coalesce(${ownerUser.username}, ${schema.organization.slug})`;
	const visibilityFilter = buildAgentSearchVisibilityFilter(audienceOrgIds);

	const rows = await db
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			ownerHandle,
		})
		.from(schema.user)
		.innerJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.leftJoin(
			ownerUser,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(ownerUser.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.leftJoin(schema.agentVisibilityGrant, eq(schema.agentVisibilityGrant.agentUserId, schema.user.id))
		.where(
			and(
				eq(schema.user.role, "agent"),
				activeAgentAndOwnerCondition(ownerUser),
				visibilityFilter,
				inArray(schema.user.id, userIds),
			),
		)
		.groupBy(...getPublicAgentUserGroupByColumns(ownerUser));
	return rows as PublicAgentSearchRow[];
}

function buildAgentSearchVisibilityFilter(audienceOrgIds: string[]) {
	const orgIds = Array.from(new Set(audienceOrgIds));
	return or(
		eq(schema.user.isPublic, true),
		...(orgIds.length > 0 ? [inArray(schema.agentVisibilityGrant.audienceOrgId, orgIds)] : []),
	);
}

function getPublicAgentUserGroupByColumns(ownerUser: typeof schema.user) {
	return [
		schema.user.id,
		schema.user.name,
		schema.user.username,
		ownerUser.username,
		schema.organization.slug,
		schema.user.agentDescription,
		schema.user.image,
		schema.user.isPublic,
		schema.user.createdAt,
	];
}
