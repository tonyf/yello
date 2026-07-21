import "dotenv/config";
import { and, asc, count, eq, ilike, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import { listVisibleOwnerAgents, type ProfileOwner } from "@/api/profiles";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { buildPaginatedResponse, parsePaginationParams } from "@/lib/pagination";
import { validationHook } from "@/lib/validators";
import { ListDirectoryQuery } from "@/schemas/directory";

type PrincipalIdentity = {
	type: "user" | "organization";
	id: string;
	name: string;
	handle: string;
	image: string | null;
	createdAt: Date;
};

function principalOrder(left: PrincipalIdentity, right: PrincipalIdentity) {
	return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
}

function visibleHumanCondition(search: string | null, ownerUserIds: string[]) {
	return and(
		or(isNull(schema.user.role), ne(schema.user.role, "agent")),
		isNotNull(schema.user.username),
		or(eq(schema.user.banned, false), isNull(schema.user.banned)),
		search
			? or(
					ilike(schema.user.name, search),
					ilike(schema.user.username, search),
					ownerUserIds.length > 0 ? inArray(schema.user.id, ownerUserIds) : undefined,
				)
			: undefined,
	);
}

function visibleOrganizationCondition(search: string | null, ownerOrgIds: string[]) {
	return and(
		search
			? or(
					ilike(schema.organization.name, search),
					ilike(schema.organization.slug, search),
					ownerOrgIds.length > 0 ? inArray(schema.organization.id, ownerOrgIds) : undefined,
				)
			: undefined,
	);
}

async function searchDirectory(
	query: { q?: string; page: number; pageSize: number },
	viewer: Pick<AuthenticatedAuthType, "user" | "agentSession">,
) {
	const search = query.q ? `%${query.q}%` : null;
	let agentOwnerUserIds: string[] = [];
	let agentOwnerOrgIds: string[] = [];

	// The agent arm only resolves matching agents to their owning principals. The
	// profile helper below remains the authority for which nested agents are shown.
	if (search) {
		const matchingOwners = await db
			.select({
				ownerType: schema.agentOwnership.ownerType,
				ownerUserId: schema.agentOwnership.ownerUserId,
				ownerOrgId: schema.agentOwnership.ownerOrgId,
			})
			.from(schema.agentOwnership)
			.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
			.where(
				and(
					eq(schema.user.role, "agent"),
					or(eq(schema.user.banned, false), isNull(schema.user.banned)),
					or(ilike(schema.user.name, search), ilike(schema.user.agentDescription, search)),
				),
			);
		agentOwnerUserIds = Array.from(
			new Set(
				matchingOwners.flatMap((owner) =>
					owner.ownerType === "user" && owner.ownerUserId ? [owner.ownerUserId] : [],
				),
			),
		);
		agentOwnerOrgIds = Array.from(
			new Set(
				matchingOwners.flatMap((owner) =>
					owner.ownerType === "organization" && owner.ownerOrgId ? [owner.ownerOrgId] : [],
				),
			),
		);
	}

	const userCondition = visibleHumanCondition(search, agentOwnerUserIds);
	const organizationCondition = visibleOrganizationCondition(search, agentOwnerOrgIds);
	const windowSize = query.page * query.pageSize;
	const [users, organizations, userCount, organizationCount] = await Promise.all([
		db
			.select({
				id: schema.user.id,
				name: schema.user.name,
				handle: schema.user.username,
				image: schema.user.image,
				createdAt: schema.user.createdAt,
			})
			.from(schema.user)
			.where(userCondition)
			.orderBy(asc(schema.user.name), asc(schema.user.id))
			.limit(windowSize),
		db
			.select({
				id: schema.organization.id,
				name: schema.organization.name,
				handle: schema.organization.slug,
				image: schema.organization.logo,
				createdAt: schema.organization.createdAt,
			})
			.from(schema.organization)
			.where(organizationCondition)
			.orderBy(asc(schema.organization.name), asc(schema.organization.id))
			.limit(windowSize),
		db.select({ count: count() }).from(schema.user).where(userCondition),
		db.select({ count: count() }).from(schema.organization).where(organizationCondition),
	]);

	const principals = [
		...users.map((user) => ({ ...user, type: "user" as const, handle: user.handle ?? "" })),
		...organizations.map((organization) => ({ ...organization, type: "organization" as const })),
	]
		.sort(principalOrder)
		.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);

	const data = await Promise.all(
		principals.map(async (principal) => {
			const owner: ProfileOwner =
				principal.type === "user"
					? {
							type: "user",
							id: principal.id,
							name: principal.name,
							username: principal.handle,
							image: principal.image,
							createdAt: principal.createdAt,
						}
					: {
							type: "organization",
							id: principal.id,
							name: principal.name,
							slug: principal.handle,
							logo: principal.image,
							createdAt: principal.createdAt,
						};
			const agents = await listVisibleOwnerAgents(owner, viewer.user, viewer.agentSession);
			return {
				type: principal.type,
				id: principal.id,
				name: principal.name,
				handle: principal.handle,
				image: principal.image,
				agents: agents.map((agent) => ({
					userId: agent.userId,
					name: agent.name,
					username: agent.username,
					handle: `${principal.handle}/${agent.username}`,
					description: agent.description,
					isPublic: agent.isPublic === true,
				})),
			};
		}),
	);

	return buildPaginatedResponse(
		data,
		Number(userCount[0]?.count ?? 0) + Number(organizationCount[0]?.count ?? 0),
		query,
	);
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", sValidator("query", ListDirectoryQuery, validationHook), async (c) => {
		const query = c.req.valid("query");
		return c.json(
			await searchDirectory(
				{ ...parsePaginationParams(query), q: query.q },
				{
					user: c.get("user"),
					agentSession: c.get("agentSession"),
				},
			),
		);
	});

export default app;
