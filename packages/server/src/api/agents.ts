import "dotenv/config";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { formatAgentHandle } from "@/lib/agent-handles";
import {
	type AgentOwner,
	type AgentOwnershipRow,
	getOwnerHandle,
	listManagedAgentUserIds,
	resolveAgentOwnersMap,
} from "@/lib/agent-ownership";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { parsePaginationParams } from "@/lib/pagination";
import { validationHook } from "@/lib/validators";
import { ListAgentsQuery } from "@/schemas/agents";

type AgentOwnershipDetailsRow = AgentOwnershipRow & {
	teamId: string | null;
	createdAt: Date;
};

type OwnerWithHandle = AgentOwner & { handle: string | null };

function ownerWithHandle(owner: AgentOwner): OwnerWithHandle {
	return { ...owner, handle: getOwnerHandle(owner) };
}

async function getAgentOwnership(agentUserId: string): Promise<AgentOwnershipDetailsRow | null> {
	const [ownership] = await db
		.select({
			agentUserId: schema.agentOwnership.agentUserId,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
			teamId: schema.agentOwnership.teamId,
			createdAt: schema.agentOwnership.createdAt,
		})
		.from(schema.agentOwnership)
		.where(eq(schema.agentOwnership.agentUserId, agentUserId))
		.limit(1);

	return ownership ?? null;
}

async function listSameOwnerAgentUserIds(callerAgentUserId: string) {
	const ownership = await getAgentOwnership(callerAgentUserId);
	if (!ownership) {
		return [];
	}

	const ownerCondition =
		ownership.ownerType === "user"
			? ownership.ownerUserId
				? and(
						eq(schema.agentOwnership.ownerType, "user"),
						eq(schema.agentOwnership.ownerUserId, ownership.ownerUserId),
					)
				: null
			: ownership.ownerOrgId
				? and(
						eq(schema.agentOwnership.ownerType, "organization"),
						eq(schema.agentOwnership.ownerOrgId, ownership.ownerOrgId),
					)
				: null;

	if (!ownerCondition) {
		return [];
	}

	const rows = await db
		.select({ agentUserId: schema.agentOwnership.agentUserId })
		.from(schema.agentOwnership)
		.where(ownerCondition);

	return rows.map((row) => row.agentUserId);
}

async function listAgentUserRows(agentUserIds: string[]) {
	const uniqueIds = Array.from(new Set(agentUserIds));
	if (uniqueIds.length === 0) {
		return [];
	}

	return db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			description: schema.user.agentDescription,
			agentInternalDescription: schema.user.agentInternalDescription,
			image: schema.user.image,
			isPublic: schema.user.isPublic,
			agentAuthId: schema.user.agentAuthId,
			createdAt: schema.user.createdAt,
			teamId: schema.agentOwnership.teamId,
		})
		.from(schema.user)
		.leftJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.where(
			and(
				eq(schema.user.role, "agent"),
				or(eq(schema.user.banned, false), isNull(schema.user.banned)),
				inArray(schema.user.id, uniqueIds),
			),
		)
		.orderBy(asc(schema.user.createdAt), asc(schema.user.id));
}

/** Owner-scope agent inventory for human managers and scoped agent callers. */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", sValidator("query", ListAgentsQuery, validationHook), async (c) => {
		const user = c.get("user");
		const agentSession = c.get("agentSession");
		const pagination = parsePaginationParams(c.req.valid("query"));
		if (
			user.role === "agent" &&
			(!agentSession || !agentSessionHasCapability(agentSession, "contacts:list", { scope: "owner" }))
		) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const isAgentCaller = user.role === "agent";
		const manageableAgentUserIds = isAgentCaller ? [] : await listManagedAgentUserIds(user.id);
		const agentUserIds = isAgentCaller ? await listSameOwnerAgentUserIds(user.id) : manageableAgentUserIds;
		const rows = await listAgentUserRows(agentUserIds);
		const total = rows.length;
		const pageRows = rows.slice((pagination.page - 1) * pagination.pageSize, pagination.page * pagination.pageSize);
		const ownerMap = await resolveAgentOwnersMap(pageRows.map((row) => row.userId));

		return c.json({
			data: pageRows.map((row) => {
				const owner = ownerMap[row.userId];
				const ownerHandle = owner ? getOwnerHandle(owner) : null;
				return {
					userId: row.userId,
					name: row.name,
					username: row.username,
					description: row.description,
					...(isAgentCaller ? {} : { agentInternalDescription: row.agentInternalDescription }),
					image: row.image,
					isPublic: row.isPublic,
					canManage: !isAgentCaller,
					callerRelation: isAgentCaller ? (row.userId === user.id ? "self" : "same_owner") : "managed",
					handle: formatAgentHandle(ownerHandle, row.username),
					agentAuthId: row.agentAuthId,
					createdAt: row.createdAt,
					teamId: owner?.type === "organization" ? (row.teamId ?? null) : null,
					owner: owner ? ownerWithHandle(owner) : null,
					ownerHandle,
				};
			}),
			pagination: {
				...pagination,
				total,
				totalPages: Math.ceil(total / pagination.pageSize),
			},
		});
	});

export default app;
