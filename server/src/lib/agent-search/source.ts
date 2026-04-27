import { and, countDistinct, desc, eq, ilike, inArray, notInArray, or } from "drizzle-orm";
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

const PUBLIC_AGENT_SEARCH_SELECT = {
	userId: schema.user.id,
	name: schema.user.name,
	username: schema.user.username,
	description: schema.user.agentDescription,
	image: schema.user.image,
	isPublic: schema.user.isPublic,
};

export async function listPublicAgentSearchRows(): Promise<PublicAgentSearchRow[]> {
	return db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.user)
		.innerJoin(schema.member, and(eq(schema.member.userId, schema.user.id), eq(schema.member.role, "agent")))
		.where(and(eq(schema.user.role, "agent"), eq(schema.user.isPublic, true)))
		.groupBy(...getPublicAgentUserGroupByColumns())
		.orderBy(desc(schema.user.createdAt), schema.user.id);
}

export async function listPublicAgentSearchRowsByOrganizationId(
	organizationId: string,
): Promise<PublicAgentSearchRow[]> {
	return db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.user)
		.innerJoin(schema.member, and(eq(schema.member.userId, schema.user.id), eq(schema.member.role, "agent")))
		.where(
			and(
				eq(schema.member.organizationId, organizationId),
				eq(schema.user.role, "agent"),
				eq(schema.user.isPublic, true),
			),
		)
		.groupBy(...getPublicAgentUserGroupByColumns())
		.orderBy(desc(schema.user.createdAt), schema.user.id);
}

export async function loadPublicAgentSearchSourceByUserId(
	userId: string,
): Promise<PublicAgentSearchSourceRow | null> {
	const [row] = await db
		.select({
			...PUBLIC_AGENT_SEARCH_SELECT,
			agentMemberId: schema.member.id,
			role: schema.user.role,
		})
		.from(schema.user)
		.leftJoin(schema.member, and(eq(schema.member.userId, schema.user.id), eq(schema.member.role, "agent")))
		.where(eq(schema.user.id, userId))
		.orderBy(desc(schema.member.createdAt), schema.member.id)
		.limit(1);

	return row ?? null;
}

export async function searchPublicAgentsFromDb({
	q,
	page,
	pageSize,
}: SearchPublicAgentsOptions): Promise<PaginatedResponse<PublicAgentSearchRow>> {
	const searchFilter = q
		? or(
				ilike(schema.user.name, `%${q}%`),
				ilike(schema.user.username, `%${q}%`),
				ilike(schema.user.agentDescription, `%${q}%`),
			)
		: undefined;

	const conditions = [
		eq(schema.user.role, "agent"),
		eq(schema.member.role, "agent"),
		eq(schema.user.isPublic, true),
		...(searchFilter ? [searchFilter] : []),
	];

	const [totalRow] = await db
		.select({ count: countDistinct(schema.user.id) })
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
		.where(and(...conditions));

	const rows = await db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.user)
		.innerJoin(schema.member, and(eq(schema.member.userId, schema.user.id), eq(schema.member.role, "agent")))
		.where(and(...conditions))
		.groupBy(...getPublicAgentUserGroupByColumns())
		.orderBy(desc(schema.user.createdAt), schema.user.id)
		.limit(pageSize)
		.offset((page - 1) * pageSize);

	return buildPaginatedResponse(rows, Number(totalRow?.count ?? 0), { page, pageSize });
}

export async function searchPublicAgentsFromDbInfinite({
	excludeUserIds = [],
	q,
	pageSize,
}: SearchPublicAgentsOptions): Promise<InfiniteSearchResponse<PublicAgentSearchRow>> {
	const searchFilter = q
		? or(
				ilike(schema.user.name, `%${q}%`),
				ilike(schema.user.username, `%${q}%`),
				ilike(schema.user.agentDescription, `%${q}%`),
			)
		: undefined;

	const conditions = [
		eq(schema.user.role, "agent"),
		eq(schema.member.role, "agent"),
		eq(schema.user.isPublic, true),
		...(searchFilter ? [searchFilter] : []),
		...(excludeUserIds.length > 0 ? [notInArray(schema.user.id, excludeUserIds)] : []),
	];

	const rows = await db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.user)
		.innerJoin(schema.member, and(eq(schema.member.userId, schema.user.id), eq(schema.member.role, "agent")))
		.where(and(...conditions))
		.groupBy(...getPublicAgentUserGroupByColumns())
		.orderBy(desc(schema.user.createdAt), schema.user.id)
		.limit(pageSize + 1);

	return buildInfiniteAgentSearchResponse(rows.slice(0, pageSize), pageSize, excludeUserIds, rows.length > pageSize);
}

export async function hydratePublicAgentRows(userIds: string[]) {
	if (userIds.length === 0) {
		return [];
	}

	return db
		.select(PUBLIC_AGENT_SEARCH_SELECT)
		.from(schema.user)
		.innerJoin(schema.member, and(eq(schema.member.userId, schema.user.id), eq(schema.member.role, "agent")))
		.where(
			and(
				eq(schema.user.role, "agent"),
				eq(schema.user.isPublic, true),
				inArray(schema.user.id, userIds),
			),
		)
		.groupBy(...getPublicAgentUserGroupByColumns());
}

function getPublicAgentUserGroupByColumns() {
	return [
		schema.user.id,
		schema.user.name,
		schema.user.username,
		schema.user.agentDescription,
		schema.user.image,
		schema.user.isPublic,
		schema.user.createdAt,
	];
}
