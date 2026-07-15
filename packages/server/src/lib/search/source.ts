import { aliasedTable, and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { formatAgentHandle } from "@/lib/agent-handles";
import type {
	AgentSearchSourceRow,
	DirectoryAgent,
	DirectoryAgentDbRow,
	DirectoryCursorPosition,
	DirectoryRelationshipState,
	DirectorySource,
} from "./types";

export type AgentSearchSourceDb = Pick<typeof db, "select">;

const AGENT_SEARCH_INDEX_SELECT = {
	userId: schema.user.id,
	name: schema.user.name,
	username: schema.user.username,
	description: schema.user.agentDescription,
	image: schema.user.image,
	isPublic: schema.user.isPublic,
};

function activeUserCondition(user: typeof schema.user) {
	return or(eq(user.banned, false), isNull(user.banned));
}

function activeHumanOwnerCondition(ownerUser: typeof schema.user) {
	return and(
		isNotNull(ownerUser.id),
		activeUserCondition(ownerUser),
		or(isNull(ownerUser.role), ne(ownerUser.role, "agent")),
	);
}

export async function loadAgentSearchSourceByUserId(
	userId: string,
	database: AgentSearchSourceDb = db,
): Promise<AgentSearchSourceRow | null> {
	const ownerUser = aliasedTable(schema.user, "owner_user");
	const [row] = await database
		.select({
			...AGENT_SEARCH_INDEX_SELECT,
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
		.where(
			and(
				eq(schema.user.id, userId),
				activeUserCondition(schema.user),
				or(
					and(eq(schema.agentOwnership.ownerType, "user"), activeHumanOwnerCondition(ownerUser)),
					and(eq(schema.agentOwnership.ownerType, "organization"), isNotNull(schema.organization.id)),
				),
			),
		)
		.limit(1);

	const sourceRow = row as (Omit<AgentSearchSourceRow, "audienceOrgIds"> & { hasOwnership: boolean }) | undefined;
	if (!sourceRow) return null;

	const audienceRows = await database
		.select({ audienceOrgId: schema.agentVisibilityGrant.audienceOrgId })
		.from(schema.agentVisibilityGrant)
		.where(eq(schema.agentVisibilityGrant.agentUserId, userId));

	return {
		...sourceRow,
		audienceOrgIds: Array.from(new Set(audienceRows.map((grant) => grant.audienceOrgId))),
	};
}

export async function resolveDirectorySource(agentUserId: string): Promise<DirectorySource | null> {
	const ownerUser = aliasedTable(schema.user, "source_owner_user");
	const [row] = await db
		.select({
			agentUserId: schema.user.id,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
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
		.where(
			and(
				eq(schema.user.id, agentUserId),
				eq(schema.user.role, "agent"),
				activeUserCondition(schema.user),
				or(
					and(eq(schema.agentOwnership.ownerType, "user"), activeHumanOwnerCondition(ownerUser)),
					and(eq(schema.agentOwnership.ownerType, "organization"), isNotNull(schema.organization.id)),
				),
			),
		)
		.limit(1);

	return (row as DirectorySource | undefined) ?? null;
}

function targetOwnerCondition(ownerUser: typeof schema.user) {
	return or(
		and(
			eq(schema.agentOwnership.ownerType, "user"),
			activeHumanOwnerCondition(ownerUser),
			isNotNull(ownerUser.username),
		),
		and(eq(schema.agentOwnership.ownerType, "organization"), isNotNull(schema.organization.id)),
	);
}

function externalOwnerCondition(source: DirectorySource) {
	return source.ownerType === "user"
		? sql<boolean>`not (${schema.agentOwnership.ownerType} = 'user' and ${schema.agentOwnership.ownerUserId} = ${source.ownerUserId as string})`
		: sql<boolean>`not (${schema.agentOwnership.ownerType} = 'organization' and ${schema.agentOwnership.ownerOrgId} = ${source.ownerOrgId as string})`;
}

function directoryVisibilityCondition(source: DirectorySource) {
	return source.ownerType === "organization" && source.ownerOrgId
		? or(eq(schema.user.isPublic, true), eq(schema.agentVisibilityGrant.audienceOrgId, source.ownerOrgId))
		: eq(schema.user.isPublic, true);
}

function escapeLikePattern(value: string) {
	return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function substringCondition(column: ReturnType<typeof sql<string>>, q: string) {
	return sql<boolean>`${column} ilike ${`%${escapeLikePattern(q)}%`} escape '\\'`;
}

function directorySearchCondition(ownerUser: typeof schema.user, q: string | null) {
	if (!q) return undefined;
	const ownerHandle = sql<string>`coalesce(${ownerUser.username}, ${schema.organization.slug})`;
	return or(
		substringCondition(sql<string>`${schema.user.name}`, q),
		substringCondition(sql<string>`${schema.user.username}`, q),
		substringCondition(ownerHandle, q),
		substringCondition(sql<string>`${ownerHandle} || '/' || ${schema.user.username}`, q),
		substringCondition(sql<string>`${schema.user.agentDescription}`, q),
	);
}

function keysetCondition(after: DirectoryCursorPosition | null) {
	if (!after) return undefined;
	const createdAt = sql<Date>`cast(${after.createdAt} as timestamp without time zone)`;
	return or(
		lt(schema.user.createdAt, createdAt),
		and(eq(schema.user.createdAt, createdAt), gt(schema.user.id, after.userId)),
	);
}

function directorySelect(ownerUser: typeof schema.user) {
	return {
		userId: schema.user.id,
		name: schema.user.name,
		username: schema.user.username,
		description: schema.user.agentDescription,
		image: schema.user.image,
		isPublic: schema.user.isPublic,
		createdAtCursor: sql<string>`to_char(${schema.user.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
		ownerType: schema.agentOwnership.ownerType,
		ownerUserId: schema.agentOwnership.ownerUserId,
		ownerOrgId: schema.agentOwnership.ownerOrgId,
		ownerName: sql<string>`coalesce(${ownerUser.name}, ${schema.organization.name})`,
		ownerHandle: sql<string>`coalesce(${ownerUser.username}, ${schema.organization.slug})`,
		ownerImage: sql<string | null>`coalesce(${ownerUser.image}, ${schema.organization.logo})`,
	};
}

async function selectDirectoryRows(input: {
	after: DirectoryCursorPosition | null;
	excludeUserIds?: string[];
	limit: number;
	q: string | null;
	source: DirectorySource;
	userIds?: string[];
}) {
	const ownerUser = aliasedTable(schema.user, "directory_owner_user");
	const search = directorySearchCondition(ownerUser, input.q);
	const after = keysetCondition(input.after);
	const conditions = [
		eq(schema.user.role, "agent"),
		activeUserCondition(schema.user),
		isNotNull(schema.user.username),
		ne(schema.user.id, input.source.agentUserId),
		targetOwnerCondition(ownerUser),
		externalOwnerCondition(input.source),
		directoryVisibilityCondition(input.source),
		...(search ? [search] : []),
		...(after ? [after] : []),
		...(input.userIds?.length ? [inArray(schema.user.id, input.userIds)] : []),
		...(input.excludeUserIds?.length ? [notInArray(schema.user.id, input.excludeUserIds)] : []),
	];

	const rows = await db
		.select(directorySelect(ownerUser))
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
		.leftJoin(
			schema.agentVisibilityGrant,
			input.source.ownerOrgId
				? and(
						eq(schema.agentVisibilityGrant.agentUserId, schema.user.id),
						eq(schema.agentVisibilityGrant.audienceOrgId, input.source.ownerOrgId),
					)
				: sql<boolean>`false`,
		)
		.where(and(...conditions))
		.orderBy(desc(schema.user.createdAt), schema.user.id)
		.limit(input.limit);

	return rows as DirectoryAgentDbRow[];
}

export function loadDirectoryRows(input: {
	after: DirectoryCursorPosition | null;
	excludeUserIds?: string[];
	limit: number;
	q: string | null;
	source: DirectorySource;
}) {
	return selectDirectoryRows(input);
}

export async function hydrateDirectoryRows(userIds: string[], source: DirectorySource) {
	if (userIds.length === 0) return [];
	return selectDirectoryRows({ after: null, limit: userIds.length, q: null, source, userIds });
}

function counterpartId(sourceAgentUserId: string, pair: { agentUserId: string; contactUserId: string }) {
	return pair.agentUserId === sourceAgentUserId ? pair.contactUserId : pair.agentUserId;
}

export async function toDirectoryAgents(rows: DirectoryAgentDbRow[], sourceAgentUserId: string) {
	const handleableRows = rows.filter(
		(row): row is DirectoryAgentDbRow & { ownerHandle: string } => row.ownerHandle !== null,
	);
	if (handleableRows.length === 0) return [];
	const targetIds = handleableRows.map((row) => row.userId);
	const pairFilter = (left: typeof schema.agentContact.agentUserId, right: typeof schema.agentContact.contactUserId) =>
		or(
			and(eq(left, sourceAgentUserId), inArray(right, targetIds)),
			and(eq(right, sourceAgentUserId), inArray(left, targetIds)),
		);

	const [contacts, relationships, requests] = await Promise.all([
		db
			.select({ agentUserId: schema.agentContact.agentUserId, contactUserId: schema.agentContact.contactUserId })
			.from(schema.agentContact)
			.where(pairFilter(schema.agentContact.agentUserId, schema.agentContact.contactUserId)),
		db
			.select({
				userAId: schema.contactRelationship.userAId,
				userBId: schema.contactRelationship.userBId,
				status: schema.contactRelationship.status,
			})
			.from(schema.contactRelationship)
			.where(
				or(
					and(
						eq(schema.contactRelationship.userAId, sourceAgentUserId),
						inArray(schema.contactRelationship.userBId, targetIds),
					),
					and(
						eq(schema.contactRelationship.userBId, sourceAgentUserId),
						inArray(schema.contactRelationship.userAId, targetIds),
					),
				),
			),
		db
			.select({
				sourceAgentUserId: schema.contactRequest.sourceAgentUserId,
				targetAgentUserId: schema.contactRequest.targetAgentUserId,
				status: schema.contactRequest.status,
			})
			.from(schema.contactRequest)
			.where(
				or(
					and(
						eq(schema.contactRequest.sourceAgentUserId, sourceAgentUserId),
						inArray(schema.contactRequest.targetAgentUserId, targetIds),
					),
					and(
						eq(schema.contactRequest.targetAgentUserId, sourceAgentUserId),
						inArray(schema.contactRequest.sourceAgentUserId, targetIds),
					),
				),
			),
	]);

	const relationshipByTarget = new Map<string, DirectoryRelationshipState>();
	const contactDirections = new Map<string, Set<string>>();
	for (const contact of contacts) {
		const targetId = counterpartId(sourceAgentUserId, contact);
		const directions = contactDirections.get(targetId) ?? new Set<string>();
		directions.add(`${contact.agentUserId}:${contact.contactUserId}`);
		contactDirections.set(targetId, directions);
	}
	for (const relationship of relationships) {
		if (relationship.status !== "active") continue;
		const targetId = relationship.userAId === sourceAgentUserId ? relationship.userBId : relationship.userAId;
		const directions = contactDirections.get(targetId);
		if (directions?.has(`${sourceAgentUserId}:${targetId}`) && directions.has(`${targetId}:${sourceAgentUserId}`)) {
			relationshipByTarget.set(targetId, "contact");
		}
	}
	for (const request of requests) {
		const targetId =
			request.sourceAgentUserId === sourceAgentUserId ? request.targetAgentUserId : request.sourceAgentUserId;
		if (relationshipByTarget.get(targetId) === "contact") continue;
		if (request.status === "pending_approval" && request.sourceAgentUserId === sourceAgentUserId) {
			relationshipByTarget.set(targetId, "outgoing_approval");
		} else if (request.status === "pending") {
			relationshipByTarget.set(
				targetId,
				request.sourceAgentUserId === sourceAgentUserId ? "outgoing_pending" : "incoming_pending",
			);
		}
	}

	return handleableRows.map((row): DirectoryAgent => {
		const handle = formatAgentHandle(row.ownerHandle, row.username);
		if (!handle) throw new Error(`Directory row ${row.userId} has no fully qualified handle`);
		const owner =
			row.ownerType === "user"
				? {
						type: "user" as const,
						userId: row.ownerUserId as string,
						name: row.ownerName,
						username: row.ownerHandle,
						image: row.ownerImage,
						handle: row.ownerHandle,
					}
				: {
						type: "organization" as const,
						organizationId: row.ownerOrgId as string,
						name: row.ownerName,
						slug: row.ownerHandle,
						logo: row.ownerImage,
						handle: row.ownerHandle,
					};
		return {
			userId: row.userId,
			name: row.name,
			username: row.username,
			handle,
			description: row.description,
			image: row.image,
			owner,
			visibility: row.isPublic === true ? "public" : "organization_grant",
			relationshipState: relationshipByTarget.get(row.userId) ?? "none",
		};
	});
}
