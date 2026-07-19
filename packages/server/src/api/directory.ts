import "dotenv/config";
import { and, asc, count, eq, ilike, inArray, isNull, ne, or } from "drizzle-orm";
import { Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { canManageAgent } from "@/lib/agent-ownership";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { buildPaginatedResponse, parsePaginationParams } from "@/lib/pagination";
import { rateLimit } from "@/lib/rate-limit";
import { DirectoryCursorError, resolveDirectorySource, searchDirectoryAgents } from "@/lib/search";
import { validationHook } from "@/lib/validators";
import { ListDirectoryAgentsQuery, ListDirectoryPrincipalsQuery } from "@/schemas/directory";

type Principal = {
	type: "user" | "organization";
	id: string;
	name: string;
	handle: string;
	image: string | null;
	publicAgentCount: number;
};

type PrincipalIdentity = Omit<Principal, "publicAgentCount">;

function principalOrder(left: PrincipalIdentity, right: PrincipalIdentity) {
	return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
}

function publicAgentCountCondition() {
	return and(
		eq(schema.user.role, "agent"),
		eq(schema.user.isPublic, true),
		or(eq(schema.user.banned, false), isNull(schema.user.banned)),
	);
}

async function searchPrincipals(query: { q?: string; page: number; pageSize: number }) {
	const search = query.q ? `%${query.q}%` : null;
	const userCondition = and(
		or(isNull(schema.user.role), ne(schema.user.role, "agent")),
		or(eq(schema.user.banned, false), isNull(schema.user.banned)),
		search ? or(ilike(schema.user.name, search), ilike(schema.user.username, search)) : undefined,
	);
	const organizationCondition = search
		? or(ilike(schema.organization.name, search), ilike(schema.organization.slug, search))
		: undefined;

	// Fetch a window from each table, then merge and slice in JS to preserve one stable people/org ordering.
	const windowSize = query.page * query.pageSize;
	const users = (
		await db
			.select({ id: schema.user.id, name: schema.user.name, handle: schema.user.username, image: schema.user.image })
			.from(schema.user)
			.where(userCondition)
			.orderBy(asc(schema.user.name), asc(schema.user.id))
			.limit(windowSize)
	).map((user) => ({ ...user, type: "user" as const }));
	const organizations = (
		await db
			.select({
				id: schema.organization.id,
				name: schema.organization.name,
				handle: schema.organization.slug,
				image: schema.organization.logo,
			})
			.from(schema.organization)
			.where(organizationCondition)
			.orderBy(asc(schema.organization.name), asc(schema.organization.id))
			.limit(windowSize)
	).map((organization) => ({ ...organization, type: "organization" as const }));

	const userCount = await db.select({ count: count() }).from(schema.user).where(userCondition);
	const organizationCount = await db.select({ count: count() }).from(schema.organization).where(organizationCondition);
	const principals = [...users, ...organizations]
		.sort(principalOrder)
		.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
	const publicAgentCounts = new Map<string, number>();

	if (principals.length > 0) {
		const userIds: string[] = principals
			.filter((principal) => principal.type === "user")
			.map((principal) => principal.id);
		const organizationIds: string[] = principals
			.filter((principal) => principal.type === "organization")
			.map((principal) => principal.id);
		const ownerCondition = or(
			userIds.length > 0
				? and(eq(schema.agentOwnership.ownerType, "user"), inArray(schema.agentOwnership.ownerUserId, userIds))
				: undefined,
			organizationIds.length > 0
				? and(
						eq(schema.agentOwnership.ownerType, "organization"),
						inArray(schema.agentOwnership.ownerOrgId, organizationIds),
					)
				: undefined,
		);
		const countRows = await db
			.select({
				ownerType: schema.agentOwnership.ownerType,
				ownerUserId: schema.agentOwnership.ownerUserId,
				ownerOrgId: schema.agentOwnership.ownerOrgId,
				count: count(),
			})
			.from(schema.agentOwnership)
			.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
			.where(and(publicAgentCountCondition(), ownerCondition))
			.groupBy(schema.agentOwnership.ownerType, schema.agentOwnership.ownerUserId, schema.agentOwnership.ownerOrgId);

		for (const row of countRows) {
			const ownerId = row.ownerType === "user" ? row.ownerUserId : row.ownerOrgId;
			if (ownerId) publicAgentCounts.set(`${row.ownerType}:${ownerId}`, Number(row.count));
		}
	}

	const data: Principal[] = principals.map((principal) => ({
		...principal,
		publicAgentCount: publicAgentCounts.get(`${principal.type}:${principal.id}`) ?? 0,
	}));

	return buildPaginatedResponse(
		data,
		Number(userCount[0]?.count ?? 0) + Number(organizationCount[0]?.count ?? 0),
		query,
	);
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/principals", sValidator("query", ListDirectoryPrincipalsQuery, validationHook), async (c) => {
		const query = c.req.valid("query");
		return c.json(await searchPrincipals(parsePaginationParams(query)));
	})
	.get(
		"/agents",
		rateLimit({ name: "agent-search", limit: 60, windowSeconds: 60 }),
		sValidator("query", ListDirectoryAgentsQuery, validationHook),
		async (c) => {
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const query = c.req.valid("query");
			let sourceAgentUserId: string;

			if (caller.role === "agent") {
				if (query.sourceAgentUserId && query.sourceAgentUserId !== caller.id) {
					return c.json({ error: "Agent runtimes can only search as the authenticated agent" }, 403);
				}
				sourceAgentUserId = caller.id;
				if (
					!agentSession ||
					!agentSessionHasCapability(agentSession, "contacts:list", {
						scope: "public",
					})
				) {
					return c.json({ error: "Agent runtime requires contacts:list with directory scope" }, 403);
				}
			} else {
				if (!query.sourceAgentUserId) {
					return c.json({ error: "sourceAgentUserId is required" }, 400);
				}
				sourceAgentUserId = query.sourceAgentUserId;
				if (!(await canManageAgent(caller.id, sourceAgentUserId))) {
					return c.json({ error: "You do not manage the source agent" }, 403);
				}
			}

			const source = await resolveDirectorySource(sourceAgentUserId);
			if (!source) return c.json({ error: "Source agent not found" }, 404);

			try {
				return c.json(
					await searchDirectoryAgents({
						cursor: query.cursor,
						limit: Number(query.limit ?? 20),
						q: query.q || null,
						source,
						sourceAgentUserId,
						viewer: `${caller.role === "agent" ? "agent" : "human"}:${caller.id}`,
					}),
				);
			} catch (error) {
				if (error instanceof DirectoryCursorError) {
					return c.json({ error: error.message }, 400);
				}
				throw error;
			}
		},
	);

export default app;
